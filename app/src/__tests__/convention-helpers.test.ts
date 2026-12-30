import assert from 'node:assert/strict';
import test from 'node:test';
import { extractHelperNames, helperRelevance } from '../api/conventionHelpers';

test('TS/JS 只取可复用声明，忽略私有成员、示例、注释与赋值数据', () => {
  assert.deepEqual(extractHelperNames('src/utils/http.ts', [
    '// export function bogus() {}',
    '/* note', 'export const bogus = () => false;', '*/',
    'export const example = `', 'export function bogus() {}', '`;',
    'export const apiKey = "a private value";',
    'function localOnly() {}',
    'export async function request<T>(path: string) {}',
    'export const formatDate = (d: Date): string => d.toISOString();',
    'export class Client {',
    '  constructor() {}',
    '  private hidden() {}',
    '  #private() {}',
    '  protected static internal() {}',
    '  public async fetchUser() { this.request(); }',
    '  static validate() {}',
    '}',
    'export const network = {',
    '  get: async (url: string) => send(url),',
    '  async retry() {}',
    '}',
    'export default function makeClient() {}',
  ].join('\n')), ['request', 'formatDate', 'Client.fetchUser', 'Client.validate', 'network.get', 'network.retry', 'makeClient']);
  assert.deepEqual(extractHelperNames('utils.cjs', 'exports.format = x => x; module.exports.http = async function() {}'), ['format', 'http']);
});

test('Java 和 C# 的公开方法保留所属类，重载去重，排除构造函数和私有入口', () => {
  assert.deepEqual(extractHelperNames('DateUtils.java', `
    public final class DateUtils {
      public DateUtils() {}
      private static int parse() { return 1; }
      public static String format(Date d) { return ""; }
      public static String format(Date d, int offset) { return ""; }
      public static <T> List<T> collect(T value) { return null; }
    }
  `), ['DateUtils.format', 'DateUtils.collect']);
  assert.deepEqual(extractHelperNames('Client.cs', `
    namespace App {
      public static class Client
      {
        public static async Task<string> GetAsync() { return ""; }
        protected void Internal() {}
      }
    }
  `), ['Client.GetAsync']);
  assert.deepEqual(extractHelperNames('Utils.kt', 'object Utils { fun now() {} }'), ['Utils.now']);
  assert.deepEqual(extractHelperNames('Tool.php', 'class Tool { public static function now() {} }'), ['Tool.now']);
});

test('Python 跳过文档字符串和嵌套函数，Go 和 Rust 按各自的可见性规则取名', () => {
  assert.deepEqual(extractHelperNames('shared/helpers.py', `
"""Example
def bogus(): pass
"""
def _internal(): pass
def money():
    def nested(): pass
class Tools:
    @staticmethod
    async def post(): pass
    def _hidden(): pass
# def fake(): pass
def now(): pass
`), ['money', 'Tools.post', 'now']);
  assert.deepEqual(extractHelperNames('utils.go', 'func hidden() {}\nfunc Parse() {}\nfunc (c *Client) Get() {}'), ['Parse', 'Client.Get']);
  assert.deepEqual(extractHelperNames('utils.rs', "pub fn now<'a>() {}\nimpl Client { pub async fn post() {} fn hidden() {} }"), ['now', 'Client.post']);
});

test('跳过不支持的语言、声明文件和疑似敏感值，入口数和扫描内容有界', () => {
  assert.deepEqual(extractHelperNames('utils.txt', 'export function fake() {}'), []);
  assert.deepEqual(extractHelperNames('types.d.ts', 'export function declaration(): void;'), []);
  assert.deepEqual(extractHelperNames('helper.ts', 'export function thisLooksLikeASecretWith12345() {}'), []);
  assert.deepEqual(extractHelperNames('helper.ts', 'export function bad片段() {}'), []);
  assert.deepEqual(extractHelperNames('H.java', ('public ' + ' '.repeat(480) + 'w\n').repeat(100) + 'public String name() {}'), ['name']);
  assert.deepEqual(extractHelperNames('helper.ts', ' '.repeat(64_000) + 'export function tooLate() {}'), []);
  const names = Array.from({ length: 100 }, (_, index) => 'helper' + index);
  assert.deepEqual(extractHelperNames('utils.ts', names.map(name => 'export function ' + name + '() {}').join('\n')), names.slice(0, 16));
});

test('按任务召回封装，符号直接命中优先于主题，路径信号更弱', () => {
  const score = (query: string, name: string, path = 'src/utils/tools.ts') => helperRelevance(query, path, name);
  assert.ok(score('封装网络请求', 'HTTPClient.post') > score('封装网络请求', 'toJson', 'utils/request.ts'));
  assert.ok(score('校验金额', 'validateMoney') > score('校验金额', 'validateUser'));
  assert.ok(score('格式化日期', 'formatDate') > score('格式化日期', 'formatPrice'));
  assert.ok(score('parse_date', 'parse_date') > score('parse_date', 'formatDate'));
  assert.ok(score('use the HTTP client', 'fetchUser', 'lib/httpClient.ts') > 0);
  assert.equal(score('修复表格滚动', 'formatDate'), 0);
  assert.equal(score('', 'formatDate'), 0);
});
