/**
 * 身份三处打通 · 行为判据（不扫源码字符串）
 *
 * A：选图 → dataURL → writeIdentity 收到白名单键 avatar → droppedKeys 为空
 * B：预览卡取值三档（ans 优先 / ans 缺失回落 identity / 两者皆空），头像与名字同规则
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { writeIdentity } from '../lib/identity.js'
import { avatarPatchFromDataUrl, resolveIdentityPreview } from '../lib/identityView.js'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='

test('A · 选图产出 avatar 补丁，且过 writeIdentity 一个字段都不丢', () => {
  const patch = avatarPatchFromDataUrl(PNG)
  assert.deepEqual(patch, { avatar: PNG }, '选图必须产出 { avatar: dataURL }')

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ident-view-'))
  const prof = writeIdentity(root, patch)
  assert.deepEqual(prof.droppedKeys, [], 'avatar 必须在白名单里，不许被丢')
  assert.equal(prof.fields.avatar, PNG)
})

test('A2 · 非图片 dataURL 不产出补丁（不许把垃圾写进档案）', () => {
  assert.equal(avatarPatchFromDataUrl('data:text/plain;base64,QQ=='), null)
  assert.equal(avatarPatchFromDataUrl(''), null)
})

test('B · 预览取值三档（ans 优先 / 回落 identity / 皆空）', () => {
  const identity = { name: 'Helena', avatar: PNG }
  assert.deepEqual(
    resolveIdentityPreview({ name: '本次填的', avatar: PNG }, identity),
    { name: '本次填的', avatar: PNG },
    '① ans 有就用 ans',
  )
  assert.deepEqual(
    resolveIdentityPreview({}, identity),
    { name: 'Helena', avatar: PNG },
    '② ans 缺失必须回落到已存档案',
  )
  assert.deepEqual(
    resolveIdentityPreview(undefined, undefined),
    { name: undefined, avatar: undefined },
    '③ 两者皆空 → 交由调用方显示占位',
  )
})
