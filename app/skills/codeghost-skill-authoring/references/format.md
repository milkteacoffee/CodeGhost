# CodeGhost项目技能格式

目录最少只需要SKILL.md，文件开头是YAML frontmatter，之后为Markdown正文。项目发现兼容.codeghost/skills、.agents/skills、.claude/skills、.codex/skills；同目录同名优先级以平台发现结果为准，名称冲突时用户自定义优先于项目，项目优先于内置。

必填name和description；建议使用单行纯文本值，复杂YAML厂商扩展不保证兼容。name为1–64位小写字母、数字和连字符，不以连字符开头/结尾，不含连续连字符，并与目录名一致。description说明做什么和何时使用，不写“万能助手”。

正文应包含：适用输入 → 定向读取 → 获准操作 → 验证 → 失败/取消 → 简短交付。只列必要references/、assets/或scripts/，不填空目录。allowed-tools在CodeGhost只作说明，不能扩大工具白名单、沙箱、工作区或审批。

名称和描述用于发现；read_skill加载正文；read_skill_resource只读单个必要资源，返回脚本文本不代表脚本已授权执行。禁止路径穿越、外部软链接和引用凭据。技能不是永久记忆、MCP连接器或新的执行权限。
