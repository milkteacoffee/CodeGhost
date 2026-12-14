/** IDE 使用原生剪贴板桥接，避免 JCEF 的 file 页面没有浏览器剪贴板权限。 */
export async function copyText(text: string): Promise<void> {
  if (typeof window !== 'undefined' && window.codeghostPost) {
    const id = 'clipboard-' + crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const done = (error?: string) => { clearTimeout(timer); window.removeEventListener('codeghost', receive); if (error) reject(new Error(error)); else resolve(); };
      const receive = (event: Event) => {
        const reply = (event as CustomEvent).detail?.events?.find((item: { type: string; id: string }) => item.type === 'reply' && item.id === id);
        if (reply) done(reply.error);
      };
      const timer = setTimeout(() => done('复制未完成，请重试'), 5000);
      window.addEventListener('codeghost', receive);
      window.codeghostPost!({ type: 'copy', id, text });
    });
  }
  if (!navigator.clipboard) throw new Error('请选择代码后复制');
  await navigator.clipboard.writeText(text);
}
