// TaskSpace glue for Cindy Chrome. It only uses the documented public
// ego-browser helpers from CitroLabs/ego-lite (MIT): listTaskSpaces,
// createTaskSpace, useTaskSpace, TaskSpace.tabs/newPage/finish, and Page.close.
// The JSON request is prepended by the native host before this script runs.

const __cindyResult = (value) =>
  console.log("CINDY_EGO_TASKSPACE " + JSON.stringify(value));
// Match ego lite's own agent-ownership rule (helpers.ts isAgentOwned), and
// honor createdBy when the app reports it so a user-created replica is never used.
const __cindySpaceIsAgentOwned = (space) =>
  !!(
    space &&
    space.ownership === "agent" &&
    (!space.createdBy || space.createdBy === "agent")
  );
const __cindyIsPageBudgetError = (error) =>
  !!(
    error &&
    (error.code === "EGO_PAGE_BUDGET_REACHED" ||
      /Page budget reached/i.test(String(error.message || error)))
  );

try {
  const request = __cindyRequest;
  const name = request.name;
  const findSpace = async () =>
    (await listTaskSpaces()).find((space) => space.name === name) || null;

  if (request.action === "openPage") {
    let existing = await findSpace();
    let task, page;
    if (!existing) {
      try {
        task = await createTaskSpace(name);
        page = task.page("p1");
      } catch (error) {
        const raced = await findSpace();
        if (!__cindySpaceIsAgentOwned(raced)) throw error;
        existing = raced;
        task = await useTaskSpace(raced.id);
      }
    } else if (__cindySpaceIsAgentOwned(existing)) {
      task = await useTaskSpace(existing.id);
    } else {
      throw new Error("EGO_TASK_SPACE_UNAVAILABLE");
    }
    if (!page) {
      try {
        page = await task.newPage();
      } catch (error) {
        if (!__cindyIsPageBudgetError(error) || !request.allowEvict) throw error;
        const protectedUrls = new Set(request.protectedUrls || []);
        const tabs = await task.tabs();
        const victim = tabs.find(
          (tab) =>
            tab &&
            tab.openedBy === "agent" &&
            !tab.active &&
            tab.page &&
            typeof tab.page.close === "function" &&
            !protectedUrls.has(tab.url),
        );
        if (!victim) throw error;
        await victim.page.close();
        page = await task.newPage();
      }
    }
    await page.goto(request.marker);
    __cindyResult({
      ok: true,
      spaceId: task.spaceId,
      name: task.name,
      created: !existing,
    });
  } else if (request.action === "finish") {
    const existing = await findSpace();
    if (!__cindySpaceIsAgentOwned(existing)) {
      __cindyResult({ ok: true, finished: false });
    } else {
      const task = await useTaskSpace(existing.id);
      // A full extension reload clears the extension's session ledger while the
      // TaskSpace and its Pages persist. Before closing every agent-opened Page,
      // require each managed agent Page to match the caller's live ledger URLs
      // (as a multiset). Any extra or legacy Page is left untouched by aborting.
      const untracked = request.expectedUrls || [];
      const remaining = new Map();
      for (const url of untracked) {
        remaining.set(url, (remaining.get(url) || 0) + 1);
      }
      let hasUntrackedPage = false;
      for (const tab of await task.tabs()) {
        if (!tab || tab.label === undefined || tab.openedBy !== "agent") continue;
        const left = remaining.get(tab.url) || 0;
        if (!left) {
          hasUntrackedPage = true;
          break;
        }
        remaining.set(tab.url, left - 1);
      }
      if (hasUntrackedPage) {
        __cindyResult({ ok: true, finished: false, skipped: "untracked_tabs" });
      } else {
        const receipt = await task.finish({ keep: [] });
        __cindyResult({
          ok: true,
          finished: true,
          closedSpace: !!(receipt && receipt.closedSpace),
        });
      }
    }
  } else if (request.action === "discardPage") {
    const existing = await findSpace();
    if (!__cindySpaceIsAgentOwned(existing)) {
      __cindyResult({ ok: true, discarded: false });
    } else {
      const task = await useTaskSpace(existing.id);
      const tabs = await task.tabs();
      const markerTab = tabs.find(
        (tab) =>
          tab &&
          tab.openedBy === "agent" &&
          tab.url === request.marker &&
          tab.page &&
          typeof tab.page.close === "function",
      );
      if (!markerTab) {
        __cindyResult({ ok: true, discarded: false });
      } else {
        // Closing the sole Page would make the SDK keep an anchor tab; finish
        // the empty space instead so a failed open leaves nothing behind.
        if (tabs.length <= 1) await task.finish({ keep: [] });
        else await markerTab.page.close();
        __cindyResult({ ok: true, discarded: true });
      }
    }
  } else {
    throw new Error("EGO_TASK_SPACE_UNAVAILABLE");
  }
} catch (error) {
  __cindyResult({
    ok: false,
    error: String((error && error.message) || error).slice(0, 120),
  });
}
