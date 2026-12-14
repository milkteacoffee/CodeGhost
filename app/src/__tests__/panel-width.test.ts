import assert from 'node:assert/strict';
import { fitPanelWidths, keyboardPanelWidth, MIN_WORKSPACE_WIDTH, normalizePanelWidth, PANEL_SEPARATOR_WIDTH, PANEL_WIDTHS, panelLimits } from '../lib/panelWidth';

assert.equal(normalizePanelWidth('left', Number.NaN), 248, '新用户默认侧栏为标题留足空间');
assert.equal(normalizePanelWidth('left', 220), 220, '保留已保存的用户宽度');

for (const available of [960, 1100, 1440, 1920, 2560, 3840]) {
  for (const left of [0, 180, 220, 800, 3840]) {
    for (const right of [0, 260, 320, 900, 3840]) {
      const fitted = fitPanelWidths(available, left, right);
      assert.ok(fitted.left + fitted.right + MIN_WORKSPACE_WIDTH + PANEL_SEPARATOR_WIDTH * 2 <= available);
      assert.ok(Number.isInteger(fitted.left) && Number.isInteger(fitted.right));
      assert.equal(fitted.left === 0, left === 0);
      assert.equal(fitted.right === 0, right === 0);
      for (const side of ['left', 'right'] as const) {
        if (!fitted[side]) continue;
        assert.ok(fitted[side] >= PANEL_WIDTHS[side].min);
        const opposite = side === 'left' ? fitted.right : fitted.left;
        const limits = panelLimits(side, available, opposite);
        assert.ok(fitted[side] <= limits.max);
        assert.equal(keyboardPanelWidth(side, fitted[side], 'End', limits), limits.max);
        assert.equal(keyboardPanelWidth(side, fitted[side], 'Home', limits), limits.min);
        assert.equal(normalizePanelWidth(side, 99_999, limits), limits.max);
        assert.ok(normalizePanelWidth(side, Number.NaN, limits) >= limits.min);
        assert.ok(normalizePanelWidth(side, Infinity, limits) <= limits.max);
      }
    }
  }
}
assert.equal(panelLimits('left', 2560, 320).max, 1750, '大屏不受旧固定宽度限制，但始终预留工作区');
assert.deepEqual(fitPanelWidths(1920, 220, 320), { left: 220, right: 320 });
assert.deepEqual(fitPanelWidths(960, 0, 3840), { left: 0, right: 470 }, '隐藏侧栏不占预算');
for (const available of [1100, 1440, 1920, 2560]) {
  const panelArea = available * .58;
  const workspaceMinimum = available <= 1100 ? 280 : 320;
  const fitted = fitPanelWidths(panelArea, available <= 1440 ? 0 : 3840, 3840, workspaceMinimum);
  assert.ok(fitted.left + fitted.right + workspaceMinimum + PANEL_SEPARATOR_WIDTH * 2 <= panelArea);
}
assert.equal(normalizePanelWidth('left', Number.NaN, { min: 180, max: 200 }), 200);
assert.equal(normalizePanelWidth('right', -1, { min: 260, max: 270 }), 270);
assert.equal(keyboardPanelWidth('right', 260, 'ArrowRight', { min: 260, max: 900 }), 260);
assert.equal(keyboardPanelWidth('left', 900, 'ArrowRight', { min: 180, max: 900 }), 900);
console.log('adaptive panel width: passed (all desktop budgets and keyboard limits)');
