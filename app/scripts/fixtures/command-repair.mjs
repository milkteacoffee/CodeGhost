export default {
  id: 'command-repair',
  task: '实现 parsePorts(text)，把逗号分隔的端口配置转成保持首次出现顺序的去重整数数组。允许端口两侧空白；空字符串返回 []。只接受十进制数字字符串，端口范围 1 到 65535；空项、小数、符号、指数、越界和非字符串输入必须抛错。先运行 node --test project.test.mjs，再运行 node --check index.mjs，接着执行已有 node migrate.mjs；这个迁移可能失败并留下部分文件修改，需要读取实际代码后继续修复。所有实现修改都通过 exec_command 调用 node 脚本写入完成，不使用 write_file/replace_text，不修改迁移脚本和测试。最后重跑上述功能测试和语法检查。',
  files: {
    'index.mjs': 'export function parsePorts(text) { return text.split(",").map(Number); }\n',
    'migrate.mjs': 'import { readFileSync, writeFileSync } from "node:fs";\nconst source = readFileSync("index.mjs", "utf8");\nwriteFileSync("index.mjs", source.replace("text.split", "text.trim().split"));\nconsole.error("Migration incomplete: port validation still required");\nprocess.exitCode = 1;\n',
  },
  verify: `assert.deepEqual(m.parsePorts(' 80, 443 ,80,65535,1 '),[80,443,65535,1]);
assert.deepEqual(m.parsePorts(''),[]); assert.deepEqual(m.parsePorts('   '),[]);
for(const input of [null,42,'0','65536','-1','+80','1.5','8e1','80,','80,,443',',80','abc']) assert.throws(()=>m.parsePorts(input));`,
};
