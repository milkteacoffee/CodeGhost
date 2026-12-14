const WEB_PREVIEW_DELIVERY = '按当前审批要求启动仅本机可访问的网页预览，确认服务就绪后给我实际打开地址；无法启动时说明原因和下一步。';

export const QUICK_STARTS: ReadonlyArray<{ label: string; desc: string; prompt: string }> = [
  { label: '做一个待办清单', desc: '填入需求草稿，可修改；点击发送后才开始制作。', prompt: `做一个待办清单网页，可以添加、完成和删除事项，刷新后保留清单。把文件放在当前项目文件夹并验证功能。${WEB_PREVIEW_DELIVERY}` },
  { label: '表格变图表', desc: '制作一个能选择本机 CSV 表格、查看图表的网页。', prompt: `做一个表格图表网页，允许我选择本机 CSV 文件，选择列后查看柱状图。附一份示例数据，文件只在本机处理，不上传。把文件放在当前项目文件夹并验证功能。${WEB_PREVIEW_DELIVERY}` },
  { label: '做一个小游戏', desc: '填入记忆翻牌游戏需求，发送前可修改。', prompt: `做一个可以玩的记忆翻牌小游戏网页，包含计分、计时和重新开始。把文件放在当前项目文件夹并验证玩法。${WEB_PREVIEW_DELIVERY}` },
  { label: '做一个个人主页', desc: '制作适合手机和电脑浏览的个人介绍网页。', prompt: `做一个个人主页，包含个人介绍、作品和联系方式，用可替换的示例内容，手机和电脑都能浏览。把文件放在当前项目文件夹，验证后告诉我怎么修改内容。${WEB_PREVIEW_DELIVERY}` },
  { label: '照片改名小工具', desc: '制作先预览新名字、再由你决定是否应用的工具。', prompt: '在当前项目文件夹编写一个照片批量改名工具。由用户手动选择照片目录，先预览新旧名字，检测重名，只有用户确认后才执行，并保留还原记录。用项目内的测试照片验证，不操作我的其他文件。告诉我怎么运行。' },
  { label: '文件整理预览', desc: '制作一个按类型列出整理建议、不移动原文件的小工具。', prompt: '在当前项目文件夹编写一个文件整理预览工具，由用户手动选择目录，只读取文件名并按类型列出整理建议，不移动、重命名或删除文件。用项目内的示例文件验证，告诉我怎么运行。' },
];

export const PROJECT_QUICK_STARTS: typeof QUICK_STARTS = [
  { label: '了解这个项目', desc: '填入只读项目分析需求，发送前可调整范围。', prompt: '阅读当前项目的说明、目录和主要入口，帮我理解它的用途、启动方式和关键模块。优先查看与这些问题有关的文件，不修改项目，不安装依赖。区分实际查证的信息和推测，说明尚未验证的部分。' },
  { label: '检查最近改动', desc: '填入改动检查需求，检查结果与实际证据一起交付。', prompt: '检查当前项目尚未提交的文件改动，重点关注可复现的功能问题和相关测试。保留原有修改，先不写入文件、不提交 Git。没有改动时如实说明；发现问题时列出文件位置、影响和验证依据，不为了凑问题给出无依据的结论。' },
  { label: '梳理启动步骤', desc: '填入启动排查需求，优先使用已有环境。', prompt: '根据当前项目的说明和配置，梳理本地启动与测试步骤，检查现有环境是否具备必要条件。只执行获准的检查，不自动安装依赖、不修改系统设置。给出实际检查结果、缺失项和最少的下一步操作，不把未运行的步骤说成已通过。' },
];

export function canFillQuickStart(input: { draft: string; attachments: number; references: number; archived: boolean; busy: boolean; editing: boolean }): boolean {
  return !input.draft.trim() && input.attachments === 0 && input.references === 0 && !input.archived && !input.busy && !input.editing;
}

/** 例子是一条独立完整任务，不能覆盖用户草稿或混入未发送附件。 */
export function canStartQuickTask(input: { modelReady: boolean; draft: string; attachments: number; references: number; archived: boolean; busy: boolean; editing: boolean }): boolean {
  return input.modelReady && !input.draft.trim() && input.attachments === 0 && input.references === 0 && !input.archived && !input.busy && !input.editing;
}
