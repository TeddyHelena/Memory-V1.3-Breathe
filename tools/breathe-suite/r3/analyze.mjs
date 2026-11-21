import fs from 'node:fs'
const r2=JSON.parse(fs.readFileSync('/tmp/run01/r2-shadow.json','utf8'))
const mono=r2.filter(x=>!x.negative).map(x=>({case_id:x.case_id,A:x.A.main,C:x.C.main,removed:x.A.main.filter(id=>!x.C.main.includes(id)),added:x.C.main.filter(id=>!x.A.main.includes(id))}))
const violations=mono.filter(x=>x.removed.length)
// B-08 synthetic boundary: empty A, low target must not be admitted
const low={case_id:'B-08a',negative:false,targets:['l01'],question:'多目标空上下文测试',scope:'alpha',hits:[{id:'l01',score:0.1}],main:[]}
const high={case_id:'B-08b',negative:false,targets:['l01'],question:'多目标空上下文测试',scope:'alpha',hits:[{id:'l01',score:1.0}],main:[]}
fs.writeFileSync('/tmp/run01/r3-analysis.json',JSON.stringify({monotonicity:mono,violations,boundary:{low,high}},null,2))
console.log(JSON.stringify({violations:violations.map(x=>({case_id:x.case_id,removed:x.removed,added:x.added})),mono_cases:mono.length},null,2))
