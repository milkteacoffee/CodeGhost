import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ResourceFilePreview } from '../components/ResourceFilePreview';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { appearanceLayoutTokens, DEFAULT_APPEARANCE, type AppearanceOptions } from '../api/appearance';
import { fileSyntaxLanguage } from '../api/syntaxLanguage';
import '../globals.css';
import '../design.css';
import '../ideWorkbench/workbench.css';
import '../components/task-changes.css';
import '../components/review-file-window.css';
import '../components/appearance-settings.css';

const java = 'package sample;\n\nimport java.util.List;\n/** 示例说明\n * TODO: 多行注释\n */\n@RestController\n@RequestMapping("/sample")\npublic class SampleController {\n\tprivate String title = "中文 <安全>";\n\tpublic int count(int n) { return n + 42; }\n}\n';
const mapper = '<?xml version="1.0"?>\n<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" "https://mybatis.org/dtd/mybatis-3-mapper.dtd">\n' + `<mapper namespace="sample.UserMapper">
  <sql id="columns">id, name, age</sql>
  <select id="find" resultType="sample.User">
    SELECT <include refid="columns"/> FROM users
    <where>
      <if test="name != null and name != 'select'">AND name = #{name,jdbcType=VARCHAR}</if>
      <choose><when test="age &gt; 0">AND age &lt; #{age}</when><otherwise>AND age &gt;= 0</otherwise></choose>
      <foreach collection="ids" item="id" open="(" separator="," close=")">#{id}</foreach>
    </where>
    <![CDATA[AND age < 42 AND score <= 100 AND state <> 'deleted' AND id = #{id}]]>
    ORDER BY ${'${column}'}
    -- #{comment} stays a comment
    <!-- SELECT #{xmlComment} -->
  </select>
  <update id="save">UPDATE users <set><if test="name != null">name = #{name},</if></set> WHERE id = #{id}</update>
</mapper>\n`;
const hostile = '<!DOCTYPE mapper [<!ENTITY remote SYSTEM "https://example.invalid/never-fetch"><!ENTITY forged "<select id=\'fake\'>SELECT 1</select>">]>\n<mapper namespace="sample.SafeMapper"><select id="safe">SELECT &remote;, &forged; FROM users WHERE id = #{id}</select></mapper>\n';
const samples: Record<string, { path: string; text: string }> = {
  java: { path: 'src/SampleController.java', text: java },
  typescript: { path: 'src/user.ts', text: 'interface User { name: string; }\nexport const value: User = {name: "Ada"};\n' },
  python: { path: 'scripts/demo.py', text: '@decorator\ndef load(value: int):\n    # 注释\n    return "中文" + str(value + 42)\n' },
  json: { path: 'package.json', text: '{"name": "sample", "count": 42, "ready": true}\n' },
  yaml: { path: 'config.yaml', text: '# 设置\napp:\n  name: sample\n  count: 42\n' },
  xml: { path: 'layout.xml', text: '<!-- 注释 -->\n<main id="sample"><h1>中文</h1></main>\n' },
  properties: { path: 'src/main/resources/application.properties', text: '# Spring 配置\nspring.application.name=sample\nserver.port=8080\nspring.datasource.url=jdbc:h2:mem:test\nmessage=中文 <安全> ${APP_NAME:sample}\nescaped\\ key=value\\\n  continued\\u4F60\n' },
  pom: { path: 'pom.xml', text: '<?xml version="1.0"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0">\n  <modelVersion>4.0.0</modelVersion>\n  <groupId>sample</groupId>\n  <artifactId>spring-demo</artifactId>\n  <properties><java.version>21</java.version></properties>\n  <description>SELECT id FROM users is not SQL here</description>\n</project>\n' },
  mapper: { path: 'src/main/resources/mapper/UserMapper.xml', text: mapper },
  'mapper-partial': { path: 'src/main/resources/mapper/IncompleteMapper.xml', text: mapper.slice(0, -12) },
  'mapper-cdata-comment': { path: 'src/main/resources/mapper/CrossCommentMapper.xml', text: '<mapper namespace="sample.CrossMapper"><select id="find">SELECT <![CDATA[/* comment]]> #{hidden} */ WHERE id = #{id}</select></mapper>\n' },
  'mapper-cdata-string': { path: 'src/main/resources/mapper/CrossStringMapper.xml', text: '<mapper namespace="sample.CrossMapper"><select id="find">SELECT <![CDATA[\'value]]> #{hidden}\' WHERE id = #{id}</select></mapper>\n' },
  'mapper-inline-comment': { path: 'src/main/resources/mapper/InlineMapper.xml', text: '<mapper namespace="sample.InlineMapper"><select id="find">SELECT 1 -- comment <if>#{hidden}</if></select></mapper>\n' },
  'html-select': { path: 'select.html', text: '<select id="find"><option>SELECT id FROM users</option></select>\n' },
  hostile: { path: 'src/main/resources/mapper/SafeMapper.xml', text: hostile },
  sql: { path: 'query.sql', text: '-- 注释\nSELECT name FROM users WHERE id = 42;\n' },
  rust: { path: 'src/main.rs', text: 'fn main() {\n    let value = "中文";\n    println!("{}", value);\n}\n' },
  shell: { path: 'scripts/run.sh', text: '#!/bin/bash\n# 注释\necho "$HOME"\n' },
  unknown: { path: 'file.unknown', text: '<script>window.__unsafeExecuted=true</script>\n完整原文🙂\n' },
  paged: { path: 'large.java', text: 'public class First {}\n'.repeat(40) + 'class LastPage {}\n' },
  wide: { path: 'wide.java', text: 'class Wide { String value = "' + 'a'.repeat(600) + '"; }\n' },
};
const controls = { reads: 0, fail: false, hold: false, release: () => {}, java, samples };
Object.assign(window, { __syntaxFixture: controls });

export function Fixture() {
  const [selected, setSelected] = useState('java'), [theme, setTheme] = useState<AppearanceOptions['codeTheme']>('github');
  const [skin, setSkin] = useState('dark'), [chat, setChat] = useState(false);
  useLayoutEffect(() => { document.getElementById('app')!.dataset.theme = skin === 'light' ? 'light' : 'dark'; }, [skin]);
  const sample = samples[selected];
  return <div className={skin === 'ide' ? 'ide-workbench' : ''} style={{ height: '100vh', display: 'flex', flexDirection: 'column',
    ...appearanceLayoutTokens({ ...DEFAULT_APPEARANCE, codeTheme: theme }) }} data-theme={skin === 'light' ? 'light' : 'dark'}>
    <nav style={{ display: 'flex', gap: 8, padding: 8, flexWrap: 'wrap' }}>
      <select aria-label="文件样例" value={selected} onChange={event => { setSelected(event.target.value); setChat(false); }}>
        {Object.keys(samples).map(name => <option key={name}>{name}</option>)}
      </select>
      <select aria-label="代码主题" value={theme} onChange={event => setTheme(event.target.value as AppearanceOptions['codeTheme'])}>
        {['github', 'one-dark', 'dracula'].map(name => <option key={name}>{name}</option>)}
      </select>
      <select aria-label="宿主样式" value={skin} onChange={event => setSkin(event.target.value)}>{['dark', 'light', 'ide'].map(name => <option key={name}>{name}</option>)}</select>
      <button onClick={() => setChat(value => !value)}>消息代码</button>
    </nav>
    {chat ? <div style={{ overflow: 'auto', padding: 20 }}><ResponseMarkdown live text={'```' + (fileSyntaxLanguage(sample.path) ?? 'text') + '\n' + sample.text + '```'} /></div>
      : <ResourceFilePreview key={sample.path} path={sample.path} loadPage={async request => {
        controls.reads++;
        if (controls.hold) await new Promise<void>(resolve => { controls.release = resolve; });
        if (controls.fail) throw Error('合成文件暂不可读');
        const bytes = new TextEncoder().encode(sample.text), size = selected === 'paged' ? 512 : 32768;
        const end = Math.min(request.offset + size, bytes.length);
        return { text: new TextDecoder().decode(bytes.slice(request.offset, end)), offset: request.offset,
          next: end === bytes.length ? null : end, totalBytes: bytes.length, revision: 'a'.repeat(64) };
      }} />}
  </div>;
}
createRoot(document.getElementById('app')!).render(<Fixture />);
