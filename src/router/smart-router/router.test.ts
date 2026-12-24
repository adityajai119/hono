import { runTest } from '../common.case.test'
import { RegExpRouter } from '../reg-exp-router'
import { TrieRouter } from '../trie-router'
import { SmartRouter } from './router'

describe('SmartRouter', () => {
  runTest({
    skip: [
      {
        reason: 'SmartRouter throws UnsupportedPathError at match(), not at add()',
        tests: ['A parameter named __proto__'],
      },
    ],
    newRouter: () =>
      new SmartRouter({
        routers: [new RegExpRouter(), new TrieRouter()],
      }),
  })
})

describe('A parameter pattern that can match `/`', () => {
  it('Should fall back to TrieRouter and match the routes through a greedy parameter', () => {
    const router = new SmartRouter<string>({
      routers: [new RegExpRouter<string>(), new TrieRouter<string>()],
    })
    router.add('ALL', '/:r{.+}', 'middleware')
    router.add('GET', '/:p{.+}/x', 'handler')

    const [res] = router.match('GET', '/a/b/x')
    expect(res).toEqual([
      ['middleware', { r: 'a/b/x' }],
      ['handler', { p: 'a/b' }],
    ])
    expect(router.name).toBe('SmartRouter + TrieRouter')
  })
})
