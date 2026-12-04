// Bench builds only: metro.config.js adds this file as a polyfill when EXPO_PUBLIC_SQUIRMY_BENCH=1,
// so it runs before React and the renderer read `__REACT_DEVTOOLS_GLOBAL_HOOK__`. The production
// renderer calls the hook's `onCommitFiberRoot` after every commit; from the committed tree it
// counts commits and which components rendered or mounted (as React DevTools does). The
// profiling renderer (SQUIRMY_BENCH_PROFILING=1) also fills in each commit's render time.
(function (global) {
  if (global.__REACT_DEVTOOLS_GLOBAL_HOOK__) return;

  // Fiber tags (react-reconciler/src/ReactWorkTags).
  var FunctionComponent = 0, ClassComponent = 1, ForwardRef = 11, MemoComponent = 14, SimpleMemoComponent = 15;
  var PerformedWork = 1;

  var stats = {
    commits: 0,
    lastCommitAt: 0,
    // The latest commit that rendered more than `smallCommit` components or mounted any: a
    // progress tick re-renders a few, so settling can wait for content and ignore the clock.
    lastContentCommitAt: 0,
    smallCommit: 6,
    rendered: 0,
    mounted: 0,
    // What each recent commit rendered: a commit that repeats one of them is a clock tick
    // (the position, a lyric line), not new content.
    recent: [],
    names: null,
    // Profiling renderer only: the root's actualDuration per commit (time spent rendering).
    renderMs: 0,
    worstRenderMs: 0,
    renders: {},
    mounts: {},
    trackComponents: true,
    roots: [],
    // The window's commits, in order: when each happened and what it mounted and rendered, so
    // a push's step can count what was drawn before its transition started.
    commitLog: [],
    // Commits that rendered and mounted nothing: React retrying a frozen screen's Suspense
    // boundary, or updates that came to nothing. Thousands of them are a loop.
    emptyCommits: 0,
    // When in the window a watched component first rendered (`watched`): when what a page shows
    // was drawn, such as an album page's songs and the sections under them.
    marks: {},
    commitAt: 0,
    reset: function () {
      stats.marks = {};
      stats.commits = 0;
      stats.emptyCommits = 0;
      stats.commitLog = [];
      stats.renderMs = 0;
      stats.worstRenderMs = 0;
      stats.renders = {};
      stats.mounts = {};
    },
  };

  function nameOf(fiber) {
    var type = fiber.type;
    if (!type) return null;
    switch (fiber.tag) {
      case FunctionComponent:
      case ClassComponent:
      case SimpleMemoComponent:
        return type.displayName || type.name || 'Anonymous';
      case ForwardRef:
        return type.displayName || (type.render && (type.render.displayName || type.render.name)) || 'ForwardRef';
      case MemoComponent:
        return type.displayName || (type.type && (type.type.displayName || type.type.name)) || 'Memo';
    }
    return null;
  }

  // Components whose first render in a window is marked; a test, when there is one, must also pass on its props.
  var watched = {
    // An album or playlist page's list, once it has songs.
    SongListPage: function (props) {
      return Boolean(props && props.sections && props.sections.some(function (section) { return section.songs && section.songs.tracks && section.songs.tracks.length; }));
    },
    AlbumFooter: null, OtherVersions: null, MoreBy: null, SimilarSongs: null, SkeletonRows: null,
  };

  function mark(name, fiber) {
    if (name === 'SongListPage' && fiber.memoizedProps && Array.isArray(fiber.memoizedProps.rails)) {
      var rails = fiber.memoizedProps.rails;
      for (var i = 0; i < rails.length; i++) {
        if (rails[i] && rails[i].id === 'versions' && stats.marks.OtherVersions === undefined) stats.marks.OtherVersions = stats.commitAt;
        if (rails[i] && rails[i].id === 'more-by' && stats.marks.MoreBy === undefined) stats.marks.MoreBy = stats.commitAt;
      }
    }
    if (!Object.prototype.hasOwnProperty.call(watched, name) || stats.marks[name] !== undefined) return;
    var test = watched[name];
    if (test && !test(fiber.memoizedProps)) return;
    stats.marks[name] = stats.commitAt;
  }

  function count(map, name) {
    map[name] = (map[name] || 0) + 1;
    if (stats.names) stats.names.push(name);
    if (map === stats.mounts) stats.mounted++;
    else stats.rendered++;
  }

  function mountTree(fiber) {
    // Iterative walk of a newly mounted subtree.
    var stack = [fiber];
    while (stack.length) {
      var node = stack.pop();
      var name = nameOf(node);
      if (name) { count(stats.mounts, name); count(stats.renders, name); mark(name, node); }
      var child = node.child;
      while (child) { stack.push(child); child = child.sibling; }
    }
  }

  function updateTree(next, prev) {
    var name = nameOf(next);
    if (name && (next.flags & PerformedWork) === PerformedWork) { count(stats.renders, name); mark(name, next); }
    // Same children as last commit: the subtree bailed out and nothing in it rendered.
    if (next.child === prev.child) return;
    var child = next.child;
    while (child) {
      var before = child.alternate;
      if (before) updateTree(child, before);
      else mountTree(child);
      child = child.sibling;
    }
  }

  global.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject: function (internals) {
      var id = this.renderers.size + 1;
      this.renderers.set(id, internals);
      return id;
    },
    checkDCE: function () {},
    onScheduleFiberRoot: function () {},
    onCommitFiberUnmount: function () {},
    onPostCommitFiberRoot: function () {},
    onCommitFiberRoot: function (rendererID, root) {
      stats.commits++;
      var now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      stats.lastCommitAt = now;
      if (stats.roots.indexOf(root) < 0) stats.roots.push(root);
      var current = root.current;
      if (typeof current.actualDuration === 'number') {
        stats.renderMs += current.actualDuration;
        if (current.actualDuration > stats.worstRenderMs) stats.worstRenderMs = current.actualDuration;
      }
      if (!stats.trackComponents) {
        stats.lastContentCommitAt = now;
        return;
      }
      var rendered = stats.rendered, mounted = stats.mounted;
      stats.commitAt = now;
      stats.names = [];
      var prev = current.alternate;
      if (prev && prev.memoizedState && prev.memoizedState.element != null) updateTree(current, prev);
      else mountTree(current);
      var signature = stats.names.sort().join(',');
      stats.names = null;
      var repeat = stats.recent.indexOf(signature) >= 0;
      stats.recent.push(signature);
      if (stats.recent.length > 8) stats.recent.shift();
      if (!repeat && (stats.mounted > mounted || stats.rendered - rendered > stats.smallCommit)) stats.lastContentCommitAt = now;
      if (stats.mounted === mounted && stats.rendered === rendered) stats.emptyCommits++;
      if (stats.commitLog.length < 500) stats.commitLog.push({ at: now, mounts: stats.mounted - mounted, renders: stats.rendered - rendered });
    },
  };
  global.__squirmyBenchReact = stats;
  global.__squirmyBenchBundleStart = Date.now();
})(typeof globalThis !== 'undefined' ? globalThis : typeof global !== 'undefined' ? global : this);
