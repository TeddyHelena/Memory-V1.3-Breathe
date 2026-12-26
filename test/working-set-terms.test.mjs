import assert from 'node:assert/strict'
import test from 'node:test'
import { overlap, sharesTerm, terms } from '../lib/route/terms.js'

test('V1.4 实词覆盖中英混排、全角、停用词和汉字二元组', () => {
  assert.deepEqual(terms('　ＴＨＥ Ｒｏｕｔｅ１２ _id X 及 关于　记忆链　'), new Set(['route12', '_id', '记忆', '忆链']))
  assert.deepEqual(terms('同学与我们'), new Set(['同学', '学与', '与我']))
})

test('V1.4 Jaccard 的空集、完全重合、部分重合和无交集', () => {
  assert.equal(overlap(new Set(), new Set()), 1)
  assert.equal(overlap(terms('接着'), terms('接着')), 1)
  assert.equal(overlap(terms('记忆链'), terms('记忆')), 0.5)
  assert.equal(overlap(terms('alpha beta'), terms('delta')), 0)
  assert.equal(sharesTerm(terms('记忆链'), terms('记忆')), true)
})
