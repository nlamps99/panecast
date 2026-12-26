// Hexclave's Users page counts registered accounts in PostgreSQL. Project metrics
// normally come from a separate analytics replica which isn't populated here.
function accountCountHook(React, readCounts) {
  return function useAccountCount(app, includeAnonymous = false) {
    const [result, setResult] = React.useState(null);
    React.useEffect(() => {
      if (!app) return;
      let disposed = false;
      let pending = false;
      async function update() {
        if (pending || document.hidden) return;
        pending = true;
        try {
          const { total_users: total, anonymous_users: anonymous } = await readCounts(app);
          if (!Number.isSafeInteger(total) || !Number.isSafeInteger(anonymous) ||
              anonymous < 0 || total < anonymous) throw new Error('Invalid user counts');
          if (!disposed) setResult({ app, total, anonymous });
        } catch {
          if (!disposed) setResult({ app, failed: true });
        } finally {
          pending = false;
        }
      }
      update();
      document.addEventListener('visibilitychange', update);
      window.addEventListener('pageshow', update);
      return () => {
        disposed = true;
        document.removeEventListener('visibilitychange', update);
        window.removeEventListener('pageshow', update);
      };
    }, [app]);
    if (!app || result?.app !== app) return undefined;
    if (result.failed) return null;
    return includeAnonymous ? result.total : result.total - result.anonymous;
  };
}
