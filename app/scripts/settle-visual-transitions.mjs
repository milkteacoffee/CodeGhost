export async function settleVisualTransitions(page) {
  await page.waitForFunction(() => document.getAnimations().every(animation =>
    !(animation instanceof CSSTransition) || animation.playState !== 'running'));
}
