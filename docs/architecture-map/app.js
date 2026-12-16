// Manta Architecture Map — Interactive Renderer
// Zero external dependencies; works directly via file:// or any static server.

(() => {
  const data = window.MANTA_ARCH;
  if (!data) {
    document.body.innerHTML = '<p style="padding:24px;color:#fb7185">Missing architecture-data.js</p>';
    return;
  }

  // Index all architecture nodes by id for instant inspector lookup & jumps.
  const nodeById = new Map();
  for (const layer of data.layers) {
    for (const node of layer.nodes) {
      nodeById.set(node.id, { ...node, layerTitle: layer.title });
    }
  }

  const state = {
    tab: 'architecture',
    selectedNodeId: 'api-gateway',
    activeFlowId: data.flows[0]?.id || '',
    query: '',
  };

  const els = {
    stats: document.getElementById('stats-bar'),
    tabs: document.getElementById('tabs'),
    search: document.getElementById('search-input'),
    workspace: document.getElementById('workspace'),
    main: document.getElementById('main-view'),
    inspector: document.getElementById('inspector'),
    footerMeta: document.getElementById('footer-meta'),
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatInline(str) {
    return esc(str)
      .replace(/`([^`]+)`/g, '<code class="code-pill">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }

  function matchesQuery(text) {
    if (!state.query) return false;
    return String(text ?? '').toLowerCase().includes(state.query);
  }

  function nodeMatches(node) {
    if (!state.query) return true;
    const blob = [
      node.title,
      node.subtitle,
      node.badge,
      node.summary,
      ...(node.files || []),
      ...(node.routes || []),
      ...(node.invariants || []),
    ].join(' ');
    return matchesQuery(blob);
  }

  function renderHeaderMeta() {
    els.stats.innerHTML = data.meta.stats
      .map((s) => `<span class="stat-pill"><span>${esc(s.label)}:</span> <strong>${esc(s.value)}</strong></span>`)
      .join('');
    els.footerMeta.textContent = `${data.meta.repo} · ${data.meta.runtime} · Schema v${data.meta.schemaVersion} · Updated ${data.meta.lastUpdated}`;
  }

  function renderArchitecture() {
    const html = [];
    html.push(`
      <div class="arch-frame">
        <div class="section-intro">
          <h2>Manta System Architecture</h2>
          <span class="hint">Click any component to inspect source files, routes, and invariants</span>
        </div>
    `);

    for (const layer of data.layers) {
      html.push(`
        <section class="layer-box ${layer.emphasized ? 'emphasized' : ''}" data-layer="${esc(layer.id)}">
          <div class="layer-header">
            <h3 class="layer-title">${esc(layer.title)}</h3>
            <p class="layer-subtitle">${esc(layer.subtitle)}</p>
          </div>
          <div class="node-grid ${esc(layer.layout)}">
      `);

      for (const node of layer.nodes) {
        const isSelected = state.selectedNodeId === node.id;
        const isMatch = state.query ? nodeMatches(node) : false;
        const isDimmed = state.query && !isMatch;
        html.push(`
          <button type="button"
            class="node-card ${isSelected ? 'selected' : ''} ${isMatch ? 'match' : ''} ${isDimmed ? 'dimmed' : ''}"
            data-node-id="${esc(node.id)}">
            <div class="node-top">
              <span class="node-title">${esc(node.title)}</span>
              ${node.badge ? `<span class="badge ${esc(node.accent || 'slate')}">${esc(node.badge)}</span>` : ''}
            </div>
            <div class="node-subtitle">${esc(node.subtitle)}</div>
          </button>
        `);
      }

      html.push(`</div></section>`);

      if (layer.connectorAfter) {
        const arrow = layer.connectorAfter.type === 'bidirectional' ? '⇅' : '↓';
        html.push(`
          <div class="connector" aria-hidden="true">
            <span class="connector-arrow">${arrow}</span>
            ${layer.connectorAfter.label ? `<span class="connector-label">${esc(layer.connectorAfter.label)}</span>` : ''}
          </div>
        `);
      }
    }

    html.push('</div>');
    els.main.innerHTML = html.join('');

    els.main.querySelectorAll('[data-node-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedNodeId = btn.getAttribute('data-node-id');
        render();
      });
    });
  }

  function renderInspector() {
    if (state.tab !== 'architecture' || !state.selectedNodeId || !nodeById.has(state.selectedNodeId)) {
      els.workspace.classList.remove('has-inspector');
      els.inspector.style.display = 'none';
      els.inspector.innerHTML = '';
      return;
    }

    const node = nodeById.get(state.selectedNodeId);
    els.workspace.classList.add('has-inspector');
    els.inspector.style.display = 'block';

    const filesHtml = node.files?.length
      ? `<div class="inspector-section">
           <h4>Source Files</h4>
           <div class="code-list">${node.files.map((f) => `<span class="code-pill">${esc(f)}</span>`).join('')}</div>
         </div>`
      : '';

    const routesHtml = node.routes?.length
      ? `<div class="inspector-section">
           <h4>Routes & Interfaces</h4>
           <div class="code-list">${node.routes.map((r) => `<span class="code-pill">${esc(r)}</span>`).join('')}</div>
         </div>`
      : '';

    const invariantsHtml = node.invariants?.length
      ? `<div class="inspector-section">
           <h4>Contracts & Invariants</h4>
           <ul class="invariant-list">${node.invariants.map((i) => `<li>${formatInline(i)}</li>`).join('')}</ul>
         </div>`
      : '';

    const jumps = (node.connections || []).filter((id) => nodeById.has(id));
    const jumpsHtml = jumps.length
      ? `<div class="inspector-section">
           <h4>Connected Components</h4>
           <div class="jump-list">
             ${jumps
               .map((id) => `<button type="button" class="jump-btn" data-jump-id="${esc(id)}">${esc(nodeById.get(id).title)} →</button>`)
               .join('')}
           </div>
         </div>`
      : '';

    els.inspector.innerHTML = `
      <div class="inspector-head">
        <div>
          <span class="badge ${esc(node.accent || 'slate')}">${esc(node.layerTitle)}</span>
          <h3>${esc(node.title)}</h3>
        </div>
        <button type="button" class="close-btn" id="close-inspector" title="Close inspector">×</button>
      </div>
      <p class="inspector-summary">${formatInline(node.summary)}</p>
      ${filesHtml}
      ${routesHtml}
      ${invariantsHtml}
      ${jumpsHtml}
    `;

    document.getElementById('close-inspector')?.addEventListener('click', () => {
      state.selectedNodeId = null;
      render();
    });

    els.inspector.querySelectorAll('[data-jump-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedNodeId = btn.getAttribute('data-jump-id');
        render();
      });
    });
  }

  function renderFlows() {
    const active = data.flows.find((f) => f.id === state.activeFlowId) || data.flows[0];
    const buttons = data.flows
      .map(
        (f) => `
        <button type="button" class="pill-btn ${f.id === active.id ? 'active' : ''}" data-flow-id="${esc(f.id)}">
          ${esc(f.title)}
        </button>`,
      )
      .join('');

    const steps = active.steps
      .map(
        (s) => `
        <article class="flow-step">
          <div class="step-num">${esc(s.step)}</div>
          <div>
            <div class="step-actor">${esc(s.actor)}</div>
            <div class="step-title">${esc(s.title)}</div>
            <p class="step-detail">${formatInline(s.detail)}</p>
            ${s.code ? `<div class="step-code">${esc(s.code)}</div>` : ''}
          </div>
        </article>`,
      )
      .join('');

    els.main.innerHTML = `
      <div class="arch-frame">
        <div class="section-intro">
          <h2>Runtime & Request Flows</h2>
          <span class="hint">Step-by-step execution traces across Fastify, Pi Agent Core, and SQLite</span>
        </div>
        <div class="flow-selector">${buttons}</div>
        <div class="flow-meta">
          <span class="badge indigo">${esc(active.badge)}</span>
          <strong style="margin-left:8px">${esc(active.title)}</strong>
          <p>${formatInline(active.summary)} <strong>Trigger:</strong> ${esc(active.trigger)}</p>
        </div>
        <div class="flow-timeline">${steps}</div>
      </div>
    `;

    els.main.querySelectorAll('[data-flow-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeFlowId = btn.getAttribute('data-flow-id');
        render();
      });
    });
  }

  function renderDatabase() {
    const groups = data.schemaGroups
      .map((g) => {
        const cards = g.tables
          .filter((t) => {
            if (!state.query) return true;
            return matchesQuery(`${g.title} ${g.owner} ${t.name} ${t.columns} ${t.notes} ${t.fk || ''}`);
          })
          .map(
            (t) => `
            <div class="db-card ${state.query ? 'match' : ''}">
              <div class="db-card-head">
                <span class="db-name">${esc(t.name)}</span>
                <span class="badge ${esc(g.accent)}">${esc(t.type)}</span>
              </div>
              <div style="font-size:11.5px;color:var(--text-muted)">
                PK: <code>${esc(t.pk)}</code>${t.fk ? ` · FK: <code>${esc(t.fk)}</code>` : ''}
              </div>
              <div class="db-cols">${esc(t.columns)}</div>
              <p class="db-notes">${formatInline(t.notes)}</p>
            </div>`,
          )
          .join('');

        if (!cards) return '';
        return `
          <section class="schema-group">
            <div class="schema-group-head">
              <h3>${esc(g.title)}</h3>
              <div class="code-list">
                <span class="code-pill">${esc(g.db)}</span>
                <span class="code-pill">${esc(g.owner)}</span>
              </div>
            </div>
            <div class="table-grid">${cards}</div>
          </section>`;
      })
      .join('');

    els.main.innerHTML = `
      <div class="arch-frame">
        <div class="section-intro">
          <h2>Database & Storage Schema (SQLite v${esc(data.meta.schemaVersion)})</h2>
          <span class="hint">Single-writer node:sqlite · Foreign keys + STRICT tables · Auth isolated in auth.sqlite</span>
        </div>
        ${groups || '<p style="color:var(--text-muted)">No tables match your filter.</p>'}
      </div>
    `;
  }

  function renderContextMemory() {
    const roles = data.contextRoles
      .filter((r) => !state.query || matchesQuery(`${r.name} ${r.when} ${r.historyCap} ${r.dossierBudget} ${r.tools.join(' ')} ${r.rules}`))
      .map(
        (r) => `
        <article class="role-card">
          <div class="node-top">
            <h3>${esc(r.name)}</h3>
            <span class="badge ${esc(r.accent)}">${esc(r.tools.length)} tools</span>
          </div>
          <div class="kv-row"><span class="kv-label">Activation</span><span class="kv-val">${formatInline(r.when)}</span></div>
          <div class="kv-row"><span class="kv-label">History Window</span><span class="kv-val">${formatInline(r.historyCap)}</span></div>
          <div class="kv-row"><span class="kv-label">Dossier Budget</span><span class="kv-val">${formatInline(r.dossierBudget)}</span></div>
          <div class="kv-row"><span class="kv-label">Memory Policy</span><span class="kv-val">${formatInline(r.memoryAccess)}</span></div>
          <div class="kv-row"><span class="kv-label">Token Reserves</span><span class="kv-val">${formatInline(r.overhead)}</span></div>
          <div class="kv-row">
            <span class="kv-label">Allowed Tools</span>
            <div class="code-list" style="margin-top:4px">${r.tools.map((t) => `<span class="code-pill">${esc(t)}</span>`).join('')}</div>
          </div>
          <div class="kv-row"><span class="kv-label">Role Contract</span><span class="kv-val">${formatInline(r.rules)}</span></div>
        </article>`,
      )
      .join('');

    const memCards = data.memoryMechanics
      .map(
        (m) => `
        <div class="db-card">
          <div class="db-card-head">
            <span class="node-title">${esc(m.title)}</span>
            <span class="badge cyan">${esc(m.value)}</span>
          </div>
          <p class="db-notes">${formatInline(m.detail)}</p>
        </div>`,
      )
      .join('');

    els.main.innerHTML = `
      <div class="arch-frame">
        <div class="section-intro">
          <h2>Context Budgets, Role Isolation & Study Memory</h2>
          <span class="hint">Every turn rebuilds a fresh bounded prompt from SQLite via select() in src/server/chat.ts</span>
        </div>
        <div class="role-grid">${roles}</div>
        <div class="section-intro" style="margin-top:8px">
          <h2>Study Memory & Recall Mechanics</h2>
          <span class="hint">src/server/memory.ts · src/server/history.ts</span>
        </div>
        <div class="mem-grid">${memCards}</div>
      </div>
    `;
  }

  function renderUserFlows() {
    const cards = data.userFlows
      .map(
        (u) => `
        <article class="uf-card">
          <div class="uf-step">STAGE ${esc(u.step)}</div>
          <h3>${esc(u.title)}</h3>
          <div class="uf-surface">${esc(u.surface)}</div>
          <ul>${u.actions.map((a) => `<li>${formatInline(a)}</li>`).join('')}</ul>
          <div class="code-list">${u.files.map((f) => `<span class="code-pill">${esc(f)}</span>`).join('')}</div>
        </article>`,
      )
      .join('');

    els.main.innerHTML = `
      <div class="arch-frame">
        <div class="section-intro">
          <h2>Learner & UI Journey</h2>
          <span class="hint">One unified study stream with zero-maintenance scheduling</span>
        </div>
        <div class="uf-grid">${cards}</div>
      </div>
    `;
  }

  function render() {
    els.tabs.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === state.tab);
    });

    if (state.tab === 'architecture') renderArchitecture();
    else if (state.tab === 'flows') renderFlows();
    else if (state.tab === 'database') renderDatabase();
    else if (state.tab === 'context') renderContextMemory();
    else if (state.tab === 'userflow') renderUserFlows();

    renderInspector();
  }

  els.tabs.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.getAttribute('data-tab');
      render();
    });
  });

  els.search.addEventListener('input', (e) => {
    state.query = e.target.value.trim().toLowerCase();
    render();
  });

  renderHeaderMeta();
  render();
})();
