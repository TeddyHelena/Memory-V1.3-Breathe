/**
 * 写路径冒烟探针（2026-09-30 新增）
 *
 * 用途：**部署后**在容器副本上正着走一遍写路径，确认线上那份构建没问题。
 * 不碰生产容器——先 cp 一份副本，把路径传进来。
 *
 * 覆盖：propose（进候选区）→ confirm（rename 到目标层）→ 重启 load({verify:true})
 *      + 可检索 + hotOrderConsistency
 *
 * 为什么要有它：B1/B2 都是"回滚路径"的洞，回归测试锁的是**失败分支**；
 * 而**成功分支**必须在真容器上走一遍，才知道部署没把正常路径弄坏。
 *
 * 用法：node test/probes/write-path-probe.mjs <容器副本目录>
 */
import fs from 'node:fs'; import path from 'node:path';
const L='/Users/admin/Desktop/Harness/plugin-dev/dsh-memory-container/lib/';
const { MemoryContainer } = await import(L+'container.js');
const { MemoryWriter } = await import(L+'writer.js');
const { searchLongterm } = await import(L+'search.js');
const dir='/tmp/b2-live';
const c=new MemoryContainer(dir); c.load({verify:true});
console.log('  载入:', c.getIndex().entries.length, '条');
const SRC={ source_session:'probe-b2-deploy', source_message:'B2 部署验证：转正路径' };
const w=new MemoryWriter(c,{useWriteLock:false,operator:'assistant'});
const prop = w.propose({ title:'B2 部署验证候选', content:'这是一条用于验证转正路径的候选，验证完即删。', tags:['验证'], scope:'global', memory_type:'world', ...SRC });
const id = prop.id ?? prop.new_id;
console.log('  ① propose:', prop.ok, id);
const before = fs.readdirSync(path.join(dir,'pending')).length;
console.log('     pending/ 条数:', before);
const conf = w.confirm(id, { targetLayer:'longterm' });
console.log('  ② confirm:', conf.ok, '| 索引指向:', c.entryMeta(id)?.file);
console.log('     pending/ 剩:', fs.readdirSync(path.join(dir,'pending')).length, '| longterm/ 含该条:', fs.readdirSync(path.join(dir,'longterm')).filter(f=>f.includes(id)).length);
const r=new MemoryContainer(dir); r.load({verify:true});
console.log('  ③ 重启 load({verify:true}): 通过 | layer=', r.entryMeta(id)?.layer);
console.log('     可检索:', searchLongterm(r,'验证转正路径',{topK:5}).length);
console.log('     hotOrderConsistency:', JSON.stringify(r.hotOrderConsistency()));
console.log('     条目总数:', r.getIndex().entries.length);
