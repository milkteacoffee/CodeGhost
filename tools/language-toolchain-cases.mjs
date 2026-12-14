import { join } from 'node:path';

export function languageToolchainCases(tools) {
  const values = [[], [2, 3], [-4, 7, 2], [100, -100, 9]];
  const expected = [0, 5, 5, 9];
  const cases = [];
  cases.push({ language: 'python', source: 'inventory.py',
    implementation: operator => `def total(values):\n    result = 0\n    for value in values:\n        result ${operator}= value\n    return result\n`,
    files: { 'test_inventory.py': `import unittest\nfrom inventory import total\nclass InventoryTests(unittest.TestCase):\n    def test_totals(self):\n        for values, expected in zip(${JSON.stringify(values)}, ${JSON.stringify(expected)}):\n            self.assertEqual(total(values), expected, "inventory assertion")\n` },
    stages: [{ program: tools.python, args: ['-B', '-m', 'unittest', '-v', 'test_inventory.py'], test: true }], failure: /AssertionError:.*inventory assertion/s });
  cases.push({ language: 'java', source: 'Inventory.java',
    implementation: operator => `class Inventory { static int total(int[] values) { int result=0; for(int value: values) result ${operator}=value; return result; } }\n`,
    files: { 'TestInventory.java': 'class TestInventory { public static void main(String[] args) { int[][] cases={{},{2,3},{-4,7,2},{100,-100,9}}; int[] expected={0,5,5,9}; for(int pos=0;pos<cases.length;pos++) if(Inventory.total(cases[pos])!=expected[pos]) throw new AssertionError("inventory assertion "+pos); System.out.println("PASS inventory 4 cases"); } }\n' },
    stages: [{ program: tools.javac, args: ['Inventory.java', 'TestInventory.java'] }, { program: tools.java, args: ['-cp', '.', 'TestInventory'], test: true }], failure: /AssertionError: inventory assertion/ });
  cases.push({ language: 'csharp', source: 'Inventory.cs',
    implementation: operator => `class Inventory { public static int Total(int[] values) { int result=0; foreach(int value in values) result ${operator}=value; return result; } }\n`,
    files: { 'Inventory.csproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
      'NuGet.Config': '<configuration><packageSources><clear /></packageSources></configuration>',
      'Program.cs': 'int[][] cases={System.Array.Empty<int>(),new[]{2,3},new[]{-4,7,2},new[]{100,-100,9}}; int[] expected={0,5,5,9}; for(int pos=0;pos<cases.Length;pos++) if(Inventory.Total(cases[pos])!=expected[pos]) throw new System.Exception("inventory assertion "+pos); System.Console.WriteLine("PASS inventory 4 cases");' },
    stages: [{ program: tools.dotnet, args: ['restore', 'Inventory.csproj', '--configfile', 'NuGet.Config', '--verbosity', 'quiet'] },
      { program: tools.dotnet, args: ['build', 'Inventory.csproj', '--no-restore', '--nologo', '--verbosity', 'quiet'] },
      { program: tools.dotnet, args: ['run', '--project', 'Inventory.csproj', '--no-build', '--no-restore'], test: true }], failure: /Exception: inventory assertion/ });
  cases.push({ language: 'cpp', source: 'inventory.hpp',
    implementation: operator => `#include <vector>\ninline int total(const std::vector<int>& values) { int result=0; for(int value: values) result ${operator}=value; return result; }\n`,
    files: { 'main.cpp': '#include "inventory.hpp"\n#include <cstdio>\nint main() { std::vector<std::vector<int>> cases={{},{2,3},{-4,7,2},{100,-100,9}}; int expected[]={0,5,5,9}; for(int pos=0;pos<4;pos++) if(total(cases[pos])!=expected[pos]) { std::fprintf(stderr,"inventory assertion %d\\n",pos); return 1; } std::puts("PASS inventory 4 cases"); return 0; }\n' },
    stages: [{ program: tools.cpp, args: ['/nologo', '/EHsc', '/std:c++17', 'main.cpp', '/Fe:inventory.exe', '/Fo:inventory.obj'] }, { program: '@workspace/inventory.exe', args: [], test: true }], failure: /inventory assertion/ });
  cases.push({ language: 'go', source: 'inventory.go',
    implementation: operator => `package inventory\nfunc Total(values []int) int { result:=0; for _,value:=range values { result ${operator}=value }; return result }\n`,
    files: { 'go.mod': 'module local/inventory\ngo 1.20\n', 'inventory_test.go': 'package inventory\nimport "testing"\nfunc TestTotals(testCase *testing.T) { cases:=[][]int{{},{2,3},{-4,7,2},{100,-100,9}}; expected:=[]int{0,5,5,9}; for pos,values:=range cases { if Total(values)!=expected[pos] { testCase.Fatalf("inventory assertion %d",pos) } } }\n' },
    stages: [{ program: tools.go, args: ['test', '-count=1', '-v', './...'], test: true }], failure: /FAIL: TestTotals[\s\S]*inventory assertion|inventory assertion[\s\S]*FAIL/ });
  const packageManifest = tools.vuePackages ? join(tools.vuePackages, 'package.json') : '';
  const vueRunner = `const {createRequire}=require('node:module');const req=createRequire(${JSON.stringify(packageManifest)});const fs=require('node:fs');const vm=require('node:vm');const assert=require('node:assert/strict');const {parse,compileScript,compileTemplate}=req('@vue/compiler-sfc');const {createSSRApp}=req('vue');const {renderToString}=req('@vue/server-renderer');const source=fs.readFileSync('Inventory.vue','utf8');const {descriptor,errors}=parse(source,{filename:'Inventory.vue'});assert.equal(errors.length,0);const script=compileScript(descriptor,{id:'inventory',genDefaultAs:'component'});const template=compileTemplate({source:descriptor.template.content,filename:'Inventory.vue',id:'inventory',compilerOptions:{mode:'function',bindingMetadata:script.bindings}});assert.equal(template.errors.length,0);const context={require:req,exports:{}};vm.runInNewContext(script.content+'\\ncomponent.render=(function(Vue){'+template.code+'\\n})(require("vue"));exports.default=component;',context);(async()=>{for(const [values,expected] of ${JSON.stringify(values.map((value, position) => [value, expected[position]]))}){const html=await renderToString(createSSRApp(context.exports.default,{values}));assert.equal(html,'<output>'+expected+'</output>','inventory assertion');}console.log('PASS inventory 4 cases');})().catch(error=>{console.error(error);process.exitCode=1;});`;
  cases.push({ language: 'vue', source: 'Inventory.vue',
    implementation: operator => `<script setup>const props=defineProps({values:Array});function total(values){let result=0;for(const value of values)result ${operator}=value;return result;}</script>\n<template><output>{{ total(props.values) }}</output></template>\n`,
    files: { 'verify.cjs': vueRunner },
    stages: [{ program: tools.node, args: ['verify.cjs'], test: true }], failure: /AssertionError.*inventory assertion/s, requires: ['vuePackages'] });
  return cases;
}

export function languageCaseReady(entry, tools) {
  const missing = entry.stages.filter(stage => !stage.program).map(() => 'executable');
  for (const name of entry.requires ?? []) if (!tools[name]) missing.push(name);
  return { ready: missing.length === 0, missing };
}
