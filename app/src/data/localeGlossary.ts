// ══════════════════════════════════════════════════
// 中文文化增强 · 内置静态资源
//
// 与专家库、连接器目录同一约定：术语表与技术栈提示**内置在二进制里**，
// 不联网、不运行时拉取。这里只放数据，逻辑在 api/localeEnhancement.ts。
//
// 长度契约（由 localeEnhancement.ts 在拼装时强制，这里只保证单条不超标）：
//   · GLOSSARY 收「直译会出错」的词，控制在 60–80 条；
//   · 每条 DOMESTIC_STACK_PACKS 提示 ≤ 400 字符（硬上限，见 STACK_PACK_MAX_CHARS）。
// ══════════════════════════════════════════════════
import type { DomesticStack } from '../api/localeEnhancement';

/**
 * 术语表：只收「直译会出错」的词，不收已有稳定译法的常见词。
 * 每条为 [英文术语, 推荐中文, 备注?]；备注只给模型看，用于强调别踩坑。
 * 这是给模型的**建议**，不是强制替换——不做输出后处理的字符串替换。
 */
export const GLOSSARY: ReadonlyArray<readonly [string, string, string?]> = [
  ['pull request', 'Pull Request / PR', '不要译成「拉取请求」或「提交请求」'],
  ['commit', '提交', '名词与动词都用「提交」，不要用「承诺」'],
  ['branch', '分支', '不要用「分支机构」'],
  ['merge', '合并', ''],
  ['rebase', 'rebase', '保留英文，中文无稳定译法'],
  ['stash', 'stash', '保留英文'],
  ['repository', '仓库', '不要用「存储库」「资料库」'],
  ['deploy', '部署', '不要用「展开」'],
  ['rollback', '回滚', ''],
  ['dependency', '依赖', '不要用「依赖性」'],
  ['refactor', '重构', ''],
  ['hook', 'Hook / 钩子', '框架语境保留英文（React Hook）'],
  ['props', 'props', '保留英文'],
  ['state', '状态', ''],
  ['middleware', '中间件', ''],
  ['cache', '缓存', '不要用「高速缓存」'],
  ['thread', '线程', '不要用「螺纹」'],
  ['socket', 'Socket / 套接字', ''],
  ['token', 'token / 令牌', '鉴权语境用「令牌」，分词语境保留 token'],
  ['payload', '负载 / payload', ''],
  ['fallback', '兜底 / 回退', '不要用「后退」'],
  ['throttle', '节流', ''],
  ['debounce', '防抖', ''],
  ['idempotent', '幂等', ''],
  ['race condition', '竞态', '不要用「种族条件」'],
  ['deadlock', '死锁', ''],
  ['concurrency', '并发', ''],
  ['async', '异步', ''],
  ['promise', 'Promise', '代码语境保留英文，勿译「承诺」'],
  ['callback', '回调', ''],
  ['closure', '闭包', ''],
  ['iterator', '迭代器', ''],
  ['generator', '生成器', ''],
  ['decorator', '装饰器', ''],
  ['annotation', '注解', 'Java 用「注解」，TS 用「装饰器」'],
  ['serialization', '序列化', ''],
  ['deserialization', '反序列化', ''],
  ['marshalling', '编组', ''],
  ['runtime', '运行时', ''],
  ['compile', '编译', '构建场景口语可用「构建」'],
  ['build', '构建', ''],
  ['lint', 'Lint / 静态检查', ''],
  ['bundle', '打包 / 包', ''],
  ['chunk', '分块', ''],
  ['transpile', '转译', ''],
  ['polyfill', 'polyfill', '保留英文'],
  ['shim', 'shim', '保留英文'],
  ['hotfix', '热修 / 紧急修复', ''],
  ['patch', '补丁 / 修订', ''],
  ['release', '发布', ''],
  ['canary', '金丝雀（发布）', ''],
  ['blue-green', '蓝绿（部署）', ''],
  ['gateway', '网关', ''],
  ['proxy', '代理', ''],
  ['load balancer', '负载均衡', ''],
  ['cluster', '集群', ''],
  ['replica', '副本', ''],
  ['sharding', '分片', ''],
  ['primary key', '主键', ''],
  ['foreign key', '外键', ''],
  ['schema', 'schema / 结构', '勿译「模式」易与 pattern 混淆'],
  ['migration', '迁移', '指数据库迁移'],
  ['ORM', 'ORM', '保留英文'],
  ['CI', 'CI / 持续集成', ''],
  ['CD', 'CD / 持续交付', ''],
  ['pipeline', '流水线', ''],
  ['artifact', '制品 / 构件', ''],
  ['sandbox', '沙箱', '勿译「沙盒」（已弃用）'],
  ['daemon', '守护进程', '勿译「精灵」'],
  ['kernel', '内核', ''],
  ['shell', 'Shell / 命令行', ''],
  ['terminal', '终端', ''],
  ['viewport', '视口', ''],
  ['breakpoint', '断点', ''],
  ['stack trace', '调用栈 / 堆栈跟踪', ''],
  ['heap', '堆', ''],
  ['queue', '队列', ''],
  ['namespace', '命名空间', ''],
];

/** 单条技术栈提示的硬上限字符数（含标点）。 */
export const STACK_PACK_MAX_CHARS = 400;

/**
 * 国内技术栈上下文包：按需启用，每包是一段简短的平台约定，不是完整文档。
 * 全部启用也不该超过 5000 字符——上下文预算优先。
 */
export const DOMESTIC_STACK_PACKS: Record<DomesticStack, string> = {
  'wechat-miniprogram':
    '微信小程序：WXML/WXSS 写模板与样式；页面生命周期 onLoad/onShow/onReady/onHide/onUnload；平台能力走 wx.request / wx.navigateTo 等 wx.* API；主包+分包总包≤2MB（分包可突破单包），单个分包也有限额；上架需微信审核，避开违规采集与诱导分享；登录用 wx.login 拿 code 再 code2Session 换 openid。',
  'alipay-miniprogram':
    '支付宝小程序：AXML/ACSS 对应模板样式；API 前缀 my.*（my.request / my.navigateTo）；生命周期 onLoad/onShow/onReady；同样有包体积限制需做分包；审核规则与微信不同，留意支付与用户信息合规；登录用 my.getAuthCode 换 userId。',
  'wecom':
    '企业微信：内部协同场景，消息/通讯录/日程走企业微信 JS-SDK 与后台 API；应用需在服务商后台配置可信域名与回调；消息加解密用 AES+签名；外部联系人（客户联系）有专门 API 与配额；别把个人微信的 wx.* 接口套到企微上。',
  'dingtalk':
    '钉钉：企业内部 OA/审批/考勤场景；开放平台分「企业内部应用」与「第三方应用」，鉴权用 appKey/appSecret 换 token；UI 可用钉钉小程序（dd.* API）或 H5 微应用；审批、工作通知、钉盘有独立 API，注意权限套件申请。',
  'harmony':
    '鸿蒙（HarmonyOS）：ArkTS + ArkUI 声明式开发；组件用 @Entry / @Component / @State 等装饰器；页面即 Component，无 React 式 JSX；构建产物是 HAP/HAR，走 DevEco Studio 与 hvigor 构建；系统能力通过 @ohos.* 与 Ability 框架调用。',
  'uniapp':
    'uni-app：Vue 语法跨端（小程序/H5/App）；用条件编译 #ifdef/#ifndef 区分平台；平台专有 API 用 uni.* 统一封装，原生差异通过 plus.* 或各端原生插件补齐；注意 H5 与小程序的路由、存储、分包机制不同，别假设一致。',
  'taro':
    'Taro：React/Vue 语法编译到多端小程序与 H5；同样用条件编译区分端；Taro.* 提供跨端 API，平台差异用 process.env.TARO_ENV 判断；各端分包、组件标签（如微信 view/swiper）需遵循目标端规范，不要套 Web DOM 思路。',
  'aliyun':
    '阿里云：常用产品对应——OSS（对象存储）、SLB/CLB（负载均衡）、RDS（云数据库）、FC（函数计算）、ACK（容器服务 K8s）；控制台在 aliyun.com 对应产品页；SDK 多为 @alicloud/* ；RAM 做权限与子账号，AccessKey 勿硬编码到前端。',
  'tencentcloud':
    '腾讯云：常用产品对应——COS（对象存储）、CLB（负载均衡）、TencentDB（云数据库）、SCF（云函数）、TKE（容器服务）；控制台在 cloud.tencent.com；SDK 为 tencentcloud-sdk-nodejs 按产品子模块引入；CAM 管权限，密钥同样勿落前端。',
  'huaweicloud':
    '华为云：常用产品对应——OBS（对象存储）、ELB（负载均衡）、RDS（云数据库）、FunctionGraph（函数）；控制台在 console.huaweicloud.com；SDK 为 @huaweicloud/* ；IAM 管权限，AK/SK 签名与阿里/腾讯略有差异，按官方 SDK 处理。',
  'gitee':
    'Gitee（码云）：国内 Git 托管，与 GitHub 类似但生态差异明显——Pull Request 叫 Pull Request（也称 PR），Issues/仓库结构相通；没有 GitHub Actions，CI 多用 Gitee Go 或接入 Jenkins；私有仓库与团队空间有配额；国内访问更稳。',
  'domestic-mirrors':
    '国内镜像源：npm 用 npmmirror（registry.npmmirror.com）；Python 用清华/阿里 PyPI 镜像（pypi.tuna.tsinghua.edu.cn）；Maven 用阿里云仓库（maven.aliyun.com/repository）；Rust 用 rsproxy/sjtu 源；Docker 用国内加速器。配置镜像可显著提升国内安装速度，但发布产物仍以官方源为准。',
};

/**
 * 用于「中转站按实际模型名判断」的国产模型特征串（小写匹配）。
 * 命中即视为国产模型，不注入中文增强；未命中（含空串）默认注入。
 */
export const DOMESTIC_MODEL_HINTS: ReadonlyArray<string> = [
  'deepseek', 'qwen', 'kimi', 'moonshot', 'glm', 'chatglm',
  'doubao', 'ernie', 'hunyuan', 'spark', 'yi-', 'lingyi',
  'baichuan', 'minimax', 'abab', 'step-', 'internlm', 'qwen3',
  'qwen2', 'sensechat', 'telechat', 'taichu', 'wisearch',
];
