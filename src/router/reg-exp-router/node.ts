import { createNullObject } from '../utils'

export const LABEL_REG_EXP_STR = '[^/]+'
// Match line terminators without changing the flags of user-defined parameter patterns.
export const ONLY_WILDCARD_REG_EXP_STR = '[^]*'
export const PREFIXED_WILDCARD_REG_EXP_STR = '[^/]*'
export const TAIL_WILDCARD_REG_EXP_STR = '(?:|/[^]*)'
export const PATH_ERROR = Symbol()

export type ParamAssocArray = [string, number][]
export interface Context {
  varIndex: number
}

const regExpMetaChars = new Set('.\\+*[^]$()')

/**
 * Sort order:
 * 1. literal
 * 2. special pattern (e.g. :label{[0-9]+})
 * 3. common label pattern (e.g. :label)
 * 4. wildcard
 */
function compareKey(a: string, b: string): number {
  if (a.length === 1) {
    return b.length === 1 ? (a < b ? -1 : 1) : -1
  }
  if (b.length === 1) {
    return 1
  }

  // wildcard: the tail wildcard precedes the only wildcard, which matches a superset of it
  if (a === ONLY_WILDCARD_REG_EXP_STR || a === TAIL_WILDCARD_REG_EXP_STR) {
    return b === ONLY_WILDCARD_REG_EXP_STR ? -1 : 1
  } else if (b === ONLY_WILDCARD_REG_EXP_STR || b === TAIL_WILDCARD_REG_EXP_STR) {
    return -1
  }

  // label
  if (a === LABEL_REG_EXP_STR) {
    return 1
  } else if (b === LABEL_REG_EXP_STR) {
    return -1
  }

  return a.length === b.length ? (a < b ? -1 : 1) : b.length - a.length
}

type RegexAtom = { kind: 'char'; code: number } | { kind: 'class'; slash: 'yes' | 'maybe' | 'no' }

// Read the escape sequence at `pattern[i]`, the character after a backslash.
const readEscape = (pattern: string, i: number): [RegexAtom, number] => {
  const e = pattern[i]
  switch (e) {
    case 'D':
    case 'W':
    case 'S':
      // a negated shorthand: all but one kind of character, `/` included
      return [{ kind: 'class', slash: 'yes' }, i + 1]
    case 'p':
    case 'P':
    case 'k':
      // a unicode property class, a named backreference, or an octal escape
      return [{ kind: 'class', slash: 'maybe' }, i + 1]
    case 'd':
    case 's':
    case 'w':
      return [{ kind: 'class', slash: 'no' }, i + 1]
    case 'c':
      // a control character, never `/`
      return [{ kind: 'char', code: 0 }, i + 2]
    case 'x': {
      const code = parseInt(pattern.slice(i + 1, i + 3), 16)
      return [{ kind: 'char', code }, i + 3]
    }
    case 'u': {
      if (pattern[i + 1] === '{') {
        const end = pattern.indexOf('}', i + 2)
        return [{ kind: 'char', code: parseInt(pattern.slice(i + 2, end), 16) }, end + 1]
      }
      return [{ kind: 'char', code: parseInt(pattern.slice(i + 1, i + 5), 16) }, i + 5]
    }
    case '0':
      // `\0` followed by octal digits is a legacy octal escape, which can be `/` (`\057`)
      return /[0-7]/.test(pattern[i + 1] ?? '')
        ? [{ kind: 'class', slash: 'maybe' }, i + 1]
        : [{ kind: 'char', code: 0 }, i + 1]
    default:
      if (e >= '1' && e <= '9') {
        // a backreference or a legacy octal escape
        return [{ kind: 'class', slash: 'maybe' }, i + 1]
      }
      // an escaped character is a literal (`\/` is `/`; `\n`, `\t` and the like are not)
      return [{ kind: 'char', code: pattern.charCodeAt(i) }, i + 1]
  }
}

// Read the character class starting at `pattern[start]` (`[`) and tell whether it can match `/`.
const readClass = (pattern: string, start: number): [boolean, number] => {
  const len = pattern.length
  let i = start + 1
  let negated = false
  if (pattern[i] === '^') {
    negated = true
    i++
  }
  if (pattern[i] === ']') {
    // `[]` matches nothing, `[^]` matches any character, `/` included
    return [negated, i + 1]
  }

  let contains = false // `/` is in the class
  let maybe = false // `/` may be in the class
  let previous: number | null = null
  let rangeStart: number | null = null
  while (i < len) {
    const c = pattern[i]
    if (c === ']') {
      return [negated ? !contains : contains || maybe, i + 1]
    }

    let atom: RegexAtom
    if (c === '-' && previous !== null && pattern[i + 1] !== ']' && i + 1 < len) {
      rangeStart = previous
      previous = null
      i++
      continue
    }
    if (c === '\\') {
      ;[atom, i] = readEscape(pattern, i + 1)
    } else {
      atom = { kind: 'char', code: pattern.charCodeAt(i) }
      i++
    }

    if (rangeStart !== null) {
      if (atom.kind === 'char') {
        if (rangeStart <= 47 && 47 <= atom.code) {
          contains = true
        }
      } else if (atom.slash !== 'no') {
        maybe = true
      }
      rangeStart = null
    } else if (atom.kind === 'char') {
      if (atom.code === 47) {
        contains = true
      }
      previous = atom.code
    } else {
      if (atom.slash === 'yes') {
        contains = true
      } else if (atom.slash === 'maybe') {
        maybe = true
      }
      previous = null
    }
  }
  return [negated ? !contains : contains || maybe, i]
}

/**
 * Whether the RegExp source `pattern` can match a string containing `/`.
 *
 * A parameter whose pattern can match `/` is not confined to one path segment. When its
 * node both ends a route and has longer routes below it, the shorter route's end marker
 * `$()` always wins the alternation after the greedy capture, so the longer routes never
 * match. A shape like that is reported as an unsupported path instead, and SmartRouter
 * falls back to TrieRouter.
 *
 * Anything this can not prove free of `/` is treated as one that can match it.
 */
const canMatchSlash = (pattern: string): boolean => {
  for (let i = 0, len = pattern.length; i < len; i++) {
    const c = pattern[i]
    if (c === '\\') {
      const [atom, next] = readEscape(pattern, i + 1)
      if (atom.kind === 'char' ? atom.code === 47 : atom.slash !== 'no') {
        return true
      }
      i = next - 1
    } else if (c === '[') {
      const [match, next] = readClass(pattern, i)
      if (match) {
        return true
      }
      i = next - 1
    } else if (c === '.' || c === '/') {
      return true
    }
  }
  return false
}

export class Node {
  // handler index of a dynamic path, or -1 for a static path terminal
  #index?: number
  #varIndex?: number
  #children: Record<string, Node> = createNullObject()
  // this node's edge is a parameter whose pattern can match `/`
  #crossesSlash = false

  insert(
    tokens: readonly string[],
    index: number,
    paramMap: ParamAssocArray,
    context: Context,
    keys: string[]
  ): void {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let node: Node = this
    for (let i = 0, len = tokens.length; i < len; i++) {
      if (node.#crossesSlash && node.#index !== undefined) {
        // the end marker of the route ending here would always be taken before
        // the rest of this path when the pattern can match `/`
        throw PATH_ERROR
      }
      const token = tokens[i]
      const pattern =
        token.length === 1
          ? token === '*'
            ? i === len - 1
              ? ['', '', ONLY_WILDCARD_REG_EXP_STR] // '*' matches to all the trailing paths
              : tokens[i + 1][0] !== '/'
                ? null // only a '*' that ends a segment is a wildcard
                : tokens[i - 1] === '/'
                  ? ['', '', LABEL_REG_EXP_STR] // a standalone '*' takes a whole segment
                  : ['', '', PREFIXED_WILDCARD_REG_EXP_STR] // 'x*' may take nothing
            : null
          : token === '/*'
            ? ['', '', TAIL_WILDCARD_REG_EXP_STR] // '/path/to/*' also matches '/path/to'
            : token.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/)

      let nextNode: Node
      if (pattern) {
        const name = pattern[1]
        let regexpStr = pattern[2] || LABEL_REG_EXP_STR
        if (name && pattern[2]) {
          if (regexpStr.startsWith('^')) {
            throw PATH_ERROR
          }
          if (new RegExp(regexpStr).test('')) {
            // an empty capture is indistinguishable from the handler marker `$()` at match time
            throw PATH_ERROR
          }
          regexpStr = regexpStr.replace(/^\((?!\?)(?=[^)]+\)$)/, '(?:') // (a|b) => (?:a|b)
          if (/\((?!\?:)/.test(regexpStr)) {
            // prefix(?:a|b) is allowed, but prefix(a|b) is not
            throw PATH_ERROR
          }
          if (regexpStr.length === 1 && regExpMetaChars.has(regexpStr)) {
            // a single-char pattern like :x{.} is ambiguous with a literal character
            throw PATH_ERROR
          }
        }

        keys.push(regexpStr)
        nextNode = node.#children[regexpStr]
        if (!nextNode) {
          if (
            regexpStr !== ONLY_WILDCARD_REG_EXP_STR &&
            (regexpStr !== TAIL_WILDCARD_REG_EXP_STR ||
              node.#children[PREFIXED_WILDCARD_REG_EXP_STR])
          ) {
            for (const k in node.#children) {
              if (
                // a single-char pattern coexists with single-char literals as a literal does
                (regexpStr.length > 1 || k.length > 1) &&
                k !== ONLY_WILDCARD_REG_EXP_STR &&
                // a prefixed wildcard only partially overlaps a tail wildcard, so the two
                // cannot be represented together
                (k !== TAIL_WILDCARD_REG_EXP_STR || regexpStr === PREFIXED_WILDCARD_REG_EXP_STR)
              ) {
                throw PATH_ERROR
              }
            }
          }
          nextNode = node.#children[regexpStr] = new Node()
          nextNode.#crossesSlash = canMatchSlash(regexpStr)
        }
        if (name !== '') {
          nextNode.#varIndex ??= context.varIndex++
          paramMap.push([name, nextNode.#varIndex])
        }
      } else {
        keys.push(token)
        nextNode = node.#children[token]
        if (!nextNode) {
          for (const k in node.#children) {
            if (
              k.length > 1 &&
              k !== ONLY_WILDCARD_REG_EXP_STR &&
              k !== TAIL_WILDCARD_REG_EXP_STR
            ) {
              throw PATH_ERROR
            }
          }
          nextNode = node.#children[token] = new Node()
        }
      }

      node = nextNode
    }

    if (node.#crossesSlash && Object.keys(node.#children).length !== 0) {
      // a route already passes through this parameter to a longer route
      throw PATH_ERROR
    }
    if (node.#index !== undefined) {
      throw PATH_ERROR
    }
    node.#index = index
  }

  buildRegExpStr(): string {
    const childKeys = Object.keys(this.#children).sort(compareKey)

    const strList = childKeys
      .map((k) => {
        const c = this.#children[k]
        const childStr = c.buildRegExpStr()
        // an empty childStr means a static-only branch, which is handled by staticMap
        return childStr === ''
          ? ''
          : (typeof c.#varIndex === 'number'
              ? `(${k})@${c.#varIndex}`
              : regExpMetaChars.has(k)
                ? `\\${k}`
                : k) + childStr
      })
      .filter(Boolean)

    if (typeof this.#index === 'number' && this.#index !== -1) {
      strList.unshift(`#${this.#index}`)
    }

    if (strList.length === 0) {
      return ''
    }
    if (strList.length === 1) {
      return strList[0]
    }

    return '(?:' + strList.join('|') + ')'
  }
}
