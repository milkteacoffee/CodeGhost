# Windows v0.0.6.2 研发预览

2026-12-14 发布。对应 [公开源码](https://github.com/milkteacoffee/CodeGhost/commit/a2096dc0074c4ed141f34f79425b6e44d5155632)。本次仅更新 Windows x64，两个文件均未签名。

| 下载文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| CodeGhost.exe | 55301120 | `e3122a88bbe573b29d701fea47e866f1632723c006f17568704b611e66cc2998` |
| CodeGhost-Setup.exe | 53656502 | `9adeae67641b078a6f0ee1971bd8c2c2501d39f49cbf8df709eb626eee41948f` |

安装器的内置载荷与免安装版一致。官网版本接口和两个文件的完整下载散列已核对。固定下载地址会随新版更新，请对照版本和散列。

本版支持读取 Cockpit Tools 网关的模型目录和批量启用对话模型。模型映射及积分扣费取决于网关与上游授权。使用模拟网关验证了两种对话协议，未实测付费订阅扣费。
