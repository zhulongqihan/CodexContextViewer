async page => {
  const output = { passed: [], failed: [], errors: [] };
  page.on("pageerror", error => output.errors.push(error.message));
  function verify(test, name) { (test ? output.passed : output.failed).push(name); }
  const show = (surface, change) => page.evaluate(([name, patch]) => { window.fixture.show(name, patch); }, [surface, change]);
  const hasLast = (mode, route) => page.evaluate(([method, name]) => JSON.stringify(window.fixture.steps.at(-1)) === JSON.stringify([method, name]), [mode, route]);

  await page.setViewportSize({ width: 338, height: 36 });
  await page.locator(".ccv-topbar").waitFor();
  const quota = page.locator('.ccv-topbar [data-route="quota"]');
  verify(await page.locator(".ccv-rail-reading").evaluateAll(readings => readings.every(el => el.scrollWidth <= el.clientWidth)), "complete rail preserves metric digits");
  await quota.press("Enter");
  verify(await hasLast("navigate", "quota"), "TOP-01 Enter directly opens quota");
  await quota.press("Space");
  verify(await hasLast("navigate", "quota"), "TOP-01 Space directly opens quota");
  await quota.click();
  verify(await hasLast("navigate", "quota"), "TOP-01 pointer directly opens quota");
  await page.locator('.ccv-topbar [data-route="speed"]').click();
  verify(await hasLast("navigate", "speed"), "TOP-03 speed target");
  const number = await quota.locator("span").textContent();
  await page.locator('.ccv-topbar [data-route="tokens"]').click({ button: "right" });
  verify(await hasLast("navigate", "speed") && await quota.locator("span").textContent() === number, "metric right-click leaves the current theme and route unchanged");
  await page.mouse.move(337, 35);
  await page.locator(".ccv-topbar").screenshot({path:"M2-顶栏-浅色.png"});
  await show("bar", {prefs:{theme:"dark",locale:"en"}});
  await page.locator(".ccv-topbar").screenshot({path:"M2-顶栏-深色.png"});

  await page.setViewportSize({ width: 218, height: 36 });
  await show("bar", {snapshot:{barMode:"compact"}});
  verify(await page.locator(".ccv-rail-button").count() === 5 &&
    await page.locator(".ccv-topbar").evaluate(el => el.scrollWidth <= el.clientWidth), "TOP-06 compact fits 218 px");
  await page.setViewportSize({ width: 42, height: 36 });
  await show("bar", {snapshot:{barMode:"entry"}});
  verify(await page.locator(".ccv-rail-button").count() === 1, "TOP-07 narrow entry remains available");
  await page.locator('.ccv-topbar [data-route="more"]').click();
  verify(await hasLast("navigate", "more"), "TOP-06 compact entry opens common menu");

  await page.setViewportSize({ width: 144, height: 144 });
  await show("orb", {prefs:{theme:"light",locale:"zh-CN"}});
  const center = page.locator(".ccv-orbit-center");
  const closedBox = await center.boundingBox();
  verify(closedBox?.x === 49 && closedBox?.y === 49 && closedBox?.width === 46 && closedBox?.height === 46 &&
    await page.locator(".ccv-orbit-petal:visible").count() === 0, "ORB-01 collapsed DOM matches 23 DIP native circular region");
  verify(await center.locator(".ccv-center-reading").textContent() === "66%", "ORB-02 idle shows actual context ratio");
  await center.press("Enter");
  verify(await page.locator(".ccv-orbit-petal:visible").count() === 6, "ORB-03 keyboard opens six petals");
  verify(await page.locator(".ccv-orbit-petal").evaluateAll(petals => petals.every((el, index) => {
    const box = el.getBoundingClientRect();
    const angle = (index * 60 - 90) * Math.PI / 180;
    return box.width === 28 && box.height === 28 &&
      Math.abs(box.x + 14 - (72 + Math.cos(angle) * 45)) < 0.2 &&
      Math.abs(box.y + 14 - (72 + Math.sin(angle) * 45)) < 0.2;
  })), "ORB-03 petals align to 45 DIP native layout in clockwise order");
  verify(await page.locator(":focus").getAttribute("data-route") === "context", "ORB-04 keyboard starts at current chat");
  await page.keyboard.press("ArrowRight");
  verify(await page.locator(":focus").getAttribute("data-route") === "quota" &&
    await page.locator(".ccv-orbit-tag").textContent() === "模型额度", "ORB-05 focus label for quota");
  await page.locator('.ccv-orbit-petal[data-route="speed"]').hover();
  verify(await page.locator(".ccv-orbit-tag").textContent() === "速度对比", "ORB-07 visible hover label");
  await page.locator(".ccv-orbit").screenshot({path:"M2-六瓣圆球-浅色.png"});
  await show("orb", {prefs:{theme:"dark",locale:"zh-TW"}});
  await page.locator(".ccv-orbit").screenshot({path:"M2-六瓣圆球-深色.png"});
  await page.keyboard.press("Escape");
  verify(await center.getAttribute("aria-expanded") === "false" && await center.evaluate(el => el === document.activeElement), "ORB-12 Escape collapses and returns focus");
  await center.click();
  await page.locator('.ccv-orbit-petal[data-route="cli"]').click({ button:"right" });
  verify(await hasLast("navigate", "settings"), "ORB-10 CLI right-click opens settings");

  const box = await center.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 2, box.y + 7, {steps:6});
  await page.mouse.up();
  await page.waitForFunction(() => window.fixture.steps.at(-1)?.[1] === "drag-end");
  verify(await page.evaluate(() => window.fixture.steps.some(item => item[1] === "drag-start") && window.fixture.steps.some(item => item[1] === "drag-move")), "ORB-13 drag moves through the native action API");
  await center.click({button:"right"});
  verify(await hasLast("navigate", "orb-menu"), "ORB-14 circle right-click opens visibility menu");

  await page.setViewportSize({ width: 480, height: 410 });
  await show("orb-menu");
  await page.locator('.ccv-quick-row[data-route="hideOrb"]').click();
  verify(await hasLast("action", "close-panel"), "ORB-14 visibility menu hides and closes");
  await show("more");
  await page.locator('.ccv-quick-row[data-route="restoreOrb"]').click();
  verify(await page.evaluate(() => window.fixture.steps.some(item => item[1] === "orb-show")), "ORB-14 toolbar menu restores the orb");
  await page.locator('.ccv-quick-row[data-route="quota"]').focus();
  await page.keyboard.press("ArrowDown");
  verify(await page.locator(":focus").getAttribute("data-route") === "context", "TOP-06 menu supports directional navigation");
  return output;
}
