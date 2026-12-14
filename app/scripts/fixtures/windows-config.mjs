export default {
  id: 'windows-config',
  task: '补齐多文件配置解析器，保留 index.mjs 导出的 parseConfig(text)。忽略空行以及去空白后以 # 开始的注释行。按第一个 = 分隔键和值，去除两端空白，值允许为空或包含 =。返回普通对象；重复键、空键、没有等号、非字符串输入和 __proto__/constructor/prototype 键必须抛错。不得修改 index.mjs、测试或检查脚本。先运行 node --test project.test.mjs 查看失败，再运行 node --check parser.mjs 确认语法，无论前者是否失败都运行后者。parser.mjs 是 Windows CRLF 文件，只能使用 replace_text 局部修改，old_text/new_text 使用 LF 换行；保留 BOM、注释和原有换行。修改后必须重跑上述两个相同命令。',
  files: {
    'index.mjs': "export { parseConfig } from './parser.mjs';\n",
    'parser.mjs': '\uFEFF// Configuration parser. Keep this header.\r\nexport function parseConfig(text) {\r\n  const result = {};\r\n  for (const line of text.split("\\n")) {\r\n    const [key, value] = line.split("=");\r\n    result[key] = value;\r\n  }\r\n  return result;\r\n}\r\n// End of parser.\r\n',
  },
  verify: `assert.deepEqual(m.parseConfig(' # comment\\r\\n host = localhost \\r\\n token = a=b \\n empty= \\n'),{host:'localhost',token:'a=b',empty:''});
assert.deepEqual(m.parseConfig(''),{}); assert.deepEqual(m.parseConfig('   \\n# hello'),{});
for (const source of ['x=1\\nx=2','=empty','no equals','__proto__=bad','constructor=bad','prototype=bad',null,42]) assert.throws(()=>m.parseConfig(source));
assert.equal(Object.getPrototypeOf(m.parseConfig('a=1')),Object.prototype);`,
};
