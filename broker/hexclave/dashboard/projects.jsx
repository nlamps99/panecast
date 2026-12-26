// Render the shortcuts only when this account already owns the DR2 project.
function projectComponents(React, projectId, css, useCount) {
  const overview = '/projects/' + encodeURIComponent(projectId);
  const users = overview + '/users';

  function People() {
    return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
      <circle cx="9" cy="8" r="3.5"/>
      <path d="M2.5 20v-1.5c0-3 2.7-5 6.5-5s6.5 2 6.5 5V20M16 5a3.5 3.5 0 0 1 0 6.5M18 14c2.5.7 3.5 2.3 3.5 5"/>
    </svg>;
  }

  function Frame({ projects, children }) {
    if (!projects.some(project => project.id === projectId)) return children;
    return <div className="pc-layout">
      <style>{css}</style>
      <nav aria-label="Panecast" className="pc-nav">
        <strong>Panecast</strong>
        <a href={users} data-panecast="nav-users"><People/>用户管理</a>
        <a href={overview} data-panecast="nav-overview">
          <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 16v-4m4 4V8m4 8v-6"/>
          </svg>项目概览
        </a>
      </nav>
      <div className="pc-main">{children}</div>
    </div>;
  }

  function Card({ project }) {
    const count = useCount(project.app);
    return <article className="pc-card" data-panecast="card">
      <a href={overview} className="pc-title">
        <span className="pc-mark" aria-hidden="true">P</span>
        <span><strong>Panecast · cmux DR2</strong><small>{project.displayName}</small></span>
        <span className="pc-arrow" aria-hidden="true">↗</span>
      </a>
      <div className="pc-footer">
        <span aria-live="polite" className="pc-stat">
          <strong data-panecast="total">{count === undefined ? '…' : count === null ? '—' : count.toLocaleString()}</strong>
          {count === null ? '读取失败' : '注册用户'}
        </span>
        <a href={users} className="pc-open" data-panecast="card-users">用户管理 <span aria-hidden="true">→</span></a>
      </div>
    </article>;
  }

  return { Frame, Card };
}
