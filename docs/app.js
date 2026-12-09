/**
 * Fluent 2 Docs UI Helpers (Zero dependencies)
 * Includes: Theme toggle (light/dark), Pivot tabs, Copy-to-clipboard,
 * Expand/Collapse accordion, and GitHub latest release badge.
 */
(() => {
  'use strict';

  /* 1. Light / Dark Theme Toggle (persisted in localStorage) */
  const THEME_KEY = 'vite_mock_api_docs_theme_v1';
  const themeBtn = document.getElementById('theme-toggle');
  const themeLabel = document.getElementById('theme-toggle-label');

  function applyTheme(theme) {
    const isDark = theme === 'dark';
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    if (themeLabel) {
      themeLabel.textContent = isDark ? 'Tema claro' : 'Tema oscuro';
    }
  }

  let savedTheme = null;
  try {
    savedTheme = localStorage.getItem(THEME_KEY);
  } catch {
    savedTheme = null;
  }
  applyTheme(savedTheme === 'dark' ? 'dark' : 'light');

  themeBtn?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore storage errors in restricted browsing modes
    }
  });

  /* 2. Fluent Pivot Tabs */
  document.querySelectorAll('[data-pivot-group]').forEach((group) => {
    const tabs = group.querySelectorAll('.pivot-tab');
    const panels = group.querySelectorAll('.tab-panel');

    function activate(tabKey) {
      tabs.forEach((btn) => {
        const match = btn.dataset.tab === tabKey;
        btn.classList.toggle('active', match);
        btn.setAttribute('aria-selected', match ? 'true' : 'false');
      });
      panels.forEach((panel) => {
        panel.classList.toggle('active', panel.dataset.panel === tabKey);
      });
    }

    tabs.forEach((btn) => {
      btn.addEventListener('click', () => activate(btn.dataset.tab));
    });
  });

  /* 3. Copy-to-Clipboard Buttons */
  document.querySelectorAll('.copy-btn[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.dataset.copy);
      if (!target) return;
      const text = target.textContent.trim();

      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }

      const prev = btn.textContent;
      btn.textContent = 'Copiado ✓';
      btn.classList.add('copied');
      setTimeout(() => {
        btn.textContent = prev;
        btn.classList.remove('copied');
      }, 1600);
    });
  });

  /* 4. Expand / Collapse All Accordion Cards */
  const toggleAllBtn = document.getElementById('toggle-all-docs');
  if (toggleAllBtn) {
    const targetId = toggleAllBtn.dataset.target || 'doc-accordion';
    const updateLabel = () => {
      const cards = Array.from(document.querySelectorAll(`#${targetId} .doc-card`));
      const allOpen = cards.length > 0 && cards.every((card) => card.open);
      toggleAllBtn.textContent = allOpen ? 'Contraer todo' : 'Expandir todo';
    };

    toggleAllBtn.addEventListener('click', () => {
      const cards = Array.from(document.querySelectorAll(`#${targetId} .doc-card`));
      const shouldOpen = cards.some((card) => !card.open);
      cards.forEach((card) => {
        card.open = shouldOpen;
      });
      updateLabel();
    });

    document.querySelectorAll(`#${targetId} .doc-card`).forEach((card) => {
      card.addEventListener('toggle', updateLabel);
    });

    updateLabel();
  }

  /* 5. Non-blocking GitHub Latest Release Badge */
  const releaseBadge = document.querySelector('[data-github-repo]');
  if (releaseBadge) {
    const repo = releaseBadge.dataset.githubRepo;
    fetch(`https://api.github.com/repos/${repo}/releases/latest`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.tag_name) {
          releaseBadge.textContent = data.tag_name;
        }
      })
      .catch(() => {});
  }
})();
