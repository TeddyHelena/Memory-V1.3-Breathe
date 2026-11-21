import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideB, SCORE_RATIO_MIN } from './b-policy.mjs'
test('B-08：空 A + 低相关目标仍拒绝',()=>{assert.equal(decideB({ratio:.1,fitsBudget:true}).status,'uncovered_low_relevance')})
test('B-08：空 A + 达标目标可准入，但不是因为空 A',()=>{assert.equal(decideB({ratio:1,fitsBudget:true}).status,'admitted')})
test('B 预算：保留 A 优先，超预算不截断',()=>{assert.equal(decideB({ratio:1,fitsBudget:false}).status,'uncovered_budget_constraint')})
test('ratio 边界阈值',()=>{assert.equal(decideB({ratio:SCORE_RATIO_MIN-.001,fitsBudget:true}).status,'uncovered_low_relevance');assert.equal(decideB({ratio:SCORE_RATIO_MIN,fitsBudget:true}).status,'admitted')})
