import type { ParamIndexMap, ParamStash } from '../../router'
import { UnsupportedPathError } from '../../router'
import { RegExpRouter } from './router'

describe('A parameter pattern that can match `/`', () => {
  it.each([
    ['/:r{.+}', '/:p{.+}/x'],
    ['/:p{.+}/x', '/:r{.+}'],
    ['/:r{.+}', '/:p{.+}/x/y'],
    ['/:f{.+\\.png}', '/:f{.+\\.png}/x.png'],
    ['/:p{(?:a|b/c)}', '/:p{(?:a|b/c)}/x'],
    ['/:p{[\\s\\S]+}', '/:p{[\\s\\S]+}/x'],
    ['/:p{\\D+}', '/:p{\\D+}/x'],
    ['/:p{[^0-9]+}', '/:p{[^0-9]+}/x'],
    ['/:p{\\x2f}', '/:p{\\x2f}/x'],
    ['/:p{\\u002f}', '/:p{\\u002f}/x'],
    ['/:p{\\057}', '/:p{\\057}/x'],
    ['/:p{[.-0]+}', '/:p{[.-0]+}/x'],
  ])('Should throw UnsupportedPathError for %s and %s', (first, second) => {
    const router = new RegExpRouter<string>()
    expect(() => {
      router.add('GET', first, first)
      router.add('GET', second, second)
    }).toThrowError(new UnsupportedPathError(second))
  })

  it.each([
    ['/:id{[0-9]+}', '/:id{[0-9]+}/edit', '/123/edit', '123'],
    ['/:id{[a-z]+}', '/:id{[a-z]+}/edit', '/abc/edit', 'abc'],
    ['/:id{\\d+}', '/:id{\\d+}/edit', '/123/edit', '123'],
    ['/:id{[^/]+}', '/:id{[^/]+}/edit', '/abc/edit', 'abc'],
    ['/:id{[^\\/]+}', '/:id{[^\\/]+}/edit', '/abc/edit', 'abc'],
  ])('Should accept %s and %s', (first, second, request, value) => {
    const router = new RegExpRouter<string>()
    router.add('GET', first, 'param')
    router.add('GET', second, 'edit')
    expect(router.match('GET', request)[0][0][0]).toBe('edit')
    const [res, stash] = router.match('GET', request)
    expect(res.length).toBe(1)
    expect(res[0][0]).toBe('edit')
    expect((stash as ParamStash)[(res[0][1] as ParamIndexMap)['id']]).toBe(value)
  })

  it('Should accept sibling greedy routes', () => {
    const router = new RegExpRouter<string>()
    router.add('GET', '/:p{.+}/x', 'x')
    router.add('GET', '/:p{.+}/y', 'y')
    expect(router.match('GET', '/a/b/x')[0][0][0]).toBe('x')
    expect(router.match('GET', '/a/b/y')[0][0][0]).toBe('y')
  })
})
