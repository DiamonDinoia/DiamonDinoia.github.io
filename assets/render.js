/* ==========================================================
   render.js — Fetches JSON data and populates the page
   Zero dependencies, vanilla JS
   ========================================================== */

async function loadJSON(path) {
  const res = await fetch(path);
  return res.json();
}

/* --- Global Search --- */

async function initGlobalSearch() {
  const input = document.getElementById('global-search');
  const resultsEl = document.getElementById('search-results');
  if (!input || !resultsEl) return;

  // Load all data
  const [profile, pubs, projects, talks, posts] = await Promise.all([
    loadJSON('data/profile.json').catch(() => null),
    loadJSON('data/publications.json').catch(() => null),
    loadJSON('data/projects.json').catch(() => null),
    loadJSON('data/talks.json').catch(() => null),
    loadJSON('data/blog.json').catch(() => null),
  ]);

  function search(query) {
    if (!query) { resultsEl.classList.remove('visible'); return; }
    resultsEl.innerHTML = '';
    let hasResults = false;

    // Search papers
    if (pubs && pubs.papers) {
      const matches = pubs.papers.filter(p =>
        p.title.toLowerCase().includes(query) ||
        p.authors.join(' ').toLowerCase().includes(query) ||
        p.venue.toLowerCase().includes(query)
      );
      if (matches.length) {
        hasResults = true;
        resultsEl.appendChild(el('div', { className: 'search-group-title' }, 'papers.hpp'));
        matches.slice(0, 8).forEach(p => {
          const a = el('a', { className: 'search-result-item', href: 'publications.html' });
          a.innerHTML = `<div class="sr-title">${p.title}</div><div class="sr-detail">${p.venue}, ${p.year}</div>`;
          resultsEl.appendChild(a);
        });
      }
    }

    // Search projects (curated + all GitHub repos)
    if (projects) {
      const allProjects = (projects.projects || []).concat(projects.other_repos || []);
      const matches = allProjects.filter(p =>
        p.name.toLowerCase().includes(query) ||
        (p.description || '').toLowerCase().includes(query) ||
        (p.langs || []).join(' ').toLowerCase().includes(query)
      );
      if (matches.length) {
        hasResults = true;
        resultsEl.appendChild(el('div', { className: 'search-group-title' }, 'projects.hpp'));
        matches.slice(0, 10).forEach(p => {
          const a = el('a', { className: 'search-result-item', href: p.url || 'projects.html' });
          a.setAttribute('target', '_blank');
          a.innerHTML = `<div class="sr-title">${p.name}</div><div class="sr-detail">${p.description || ''}</div>`;
          resultsEl.appendChild(a);
        });
      }
    }

    // Search talks
    if (talks) {
      const allTalks = (talks.talks || []).concat(talks.lectures || []);
      const matches = allTalks.filter(t =>
        t.title.toLowerCase().includes(query) ||
        (t.event || '').toLowerCase().includes(query) ||
        t.org && t.org.toLowerCase().includes(query)
      );
      if (matches.length) {
        hasResults = true;
        resultsEl.appendChild(el('div', { className: 'search-group-title' }, 'talks.hpp'));
        matches.slice(0, 8).forEach(t => {
          const a = el('a', { className: 'search-result-item', href: 'talks.html' });
          a.innerHTML = `<div class="sr-title">${t.title}</div><div class="sr-detail">${t.event || t.org}</div>`;
          resultsEl.appendChild(a);
        });
      }
    }

    // Search blog posts
    if (posts) {
      const matches = posts.filter(p => p.title.toLowerCase().includes(query));
      if (matches.length) {
        hasResults = true;
        resultsEl.appendChild(el('div', { className: 'search-group-title' }, 'blog.hpp'));
        matches.slice(0, 8).forEach(p => {
          const a = el('a', { className: 'search-result-item', href: `blog.html?post=${p.slug}` });
          a.innerHTML = `<div class="sr-title">${p.title}</div><div class="sr-detail">${p.date}</div>`;
          resultsEl.appendChild(a);
        });
      }
    }

    // Search profile
    if (profile) {
      const sections = ['education', 'experience', 'awards'];
      sections.forEach(section => {
        if (!profile[section]) return;
        const matches = profile[section].filter(item => {
          const text = Object.values(item).join(' ').toLowerCase();
          return text.includes(query);
        });
        if (matches.length) {
          hasResults = true;
          resultsEl.appendChild(el('div', { className: 'search-group-title' }, 'about.hpp — ' + section));
          matches.slice(0, 4).forEach(m => {
            const a = el('a', { className: 'search-result-item', href: 'index.html' });
            const label = m.degree || m.role || m.title || '';
            const detail = m.institution || m.org || m.issuer || '';
            a.innerHTML = `<div class="sr-title">${label}</div><div class="sr-detail">${detail}</div>`;
            resultsEl.appendChild(a);
          });
        }
      });
    }

    if (!hasResults) {
      resultsEl.appendChild(el('div', { className: 'search-no-results' }, 'no matches'));
    }

    resultsEl.classList.add('visible');
  }

  let timeout;
  input.addEventListener('input', () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => search(input.value.toLowerCase().trim()), 150);
  });

  // Close on click outside
  document.addEventListener('click', e => {
    if (!e.target.closest('.tab-search') && !e.target.closest('.search-results')) {
      resultsEl.classList.remove('visible');
    }
  });

  // Close on Escape
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      input.value = '';
      resultsEl.classList.remove('visible');
      input.blur();
    }
  });
}

// Auto-init on load
document.addEventListener('DOMContentLoaded', initGlobalSearch);

/* --- Helpers --- */

function el(tag, attrs, ...children) {
  const e = document.createElement(tag);
  if (attrs) Object.entries(attrs).forEach(([k, v]) => {
    if (k === 'className') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v);
  });
  children.forEach(c => {
    if (typeof c === 'string') e.appendChild(document.createTextNode(c));
    else if (c) e.appendChild(c);
  });
  return e;
}

function line(content) {
  const div = el('div', { className: 'line' });
  const lc = el('div', { className: 'line-content' });
  if (typeof content === 'string') lc.innerHTML = content;
  else if (content) lc.appendChild(content);
  else lc.innerHTML = '&nbsp;';
  div.appendChild(lc);
  return div;
}

/* --- Entry helpers: the papers.hpp look, shared by every page --- */

function section(title) {
  const id = 'section-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `<h2 id="${id}"><span class="cm">// </span>${title}</h2>`;
}

function yearHeader(year) {
  return `<h3 id="year-${year}"><span class="cm">// ─── </span><span class="num">${year}</span></h3>`;
}

function linkTo(url, text) {
  return url ? `<a href="${url}">${text}</a>` : text;
}

// "where, extra..., when": the place in purple, the date in orange.
function meta(where, when, ...extra) {
  return [where && `<span class="venue-name">${where}</span>`, ...extra, when && `<span class="venue-year">${when}</span>`]
    .filter(Boolean).join(', ');
}

function badges(links) {
  const row = el('div');
  links.forEach(l => row.appendChild(el('a', { className: `badge badge-${l.type || 'doi'}`, href: l.url }, l.label)));
  return row;
}

function entry(title, metaHTML, note, links) {
  const wrap = el('div', { className: 'pub-entry' });
  wrap.appendChild(line(el('div', { className: 'pub-title', html: title })));
  if (note) wrap.appendChild(line(el('div', { className: 'pub-authors', html: note })));
  if (metaHTML) wrap.appendChild(line(el('div', { className: 'pub-venue', html: metaHTML })));
  if (links && links.length) wrap.appendChild(line(badges(links)));
  return wrap;
}

/* --- About Page --- */

async function renderAbout() {
  const d = await loadJSON('data/profile.json');
  const container = document.getElementById('content');
  if (!container) return;

  const lines = el('div', { className: 'lines' });

  lines.appendChild(line(`<span class="kw">#pragma once</span>`));
  lines.appendChild(line(null));
  lines.appendChild(line(`<h1 class="hero-title">${d.name}<span class="cursor"></span></h1>`));
  lines.appendChild(line(`<div class="subtitle">${d.role}, ${d.org}, ${d.location}</div>`));
  lines.appendChild(line(null));

  // About
  lines.appendChild(line(section('About')));
  const bioDiv = el('div', { className: 'line' });
  const bioLC = el('div', { className: 'line-content clearfix' });
  if (d.photo) {
    bioLC.appendChild(el('img', { className: 'profile-photo', src: d.photo, alt: d.name }));
  } else {
    bioLC.appendChild(el('div', { className: 'photo-placeholder', html: '// photo' }));
  }
  d.bio.forEach(p => bioLC.appendChild(el('p', { html: p })));
  bioDiv.appendChild(bioLC);
  lines.appendChild(bioDiv);
  lines.appendChild(line(null));

  // Experience
  if (d.experience && d.experience.length) {
    lines.appendChild(line(section('Experience')));
    d.experience.forEach(exp => lines.appendChild(entry(exp.role, meta(exp.org, exp.years, exp.location), exp.desc)));
    lines.appendChild(line(null));
  }

  // Education
  if (d.education && d.education.length) {
    lines.appendChild(line(section('Education')));
    d.education.forEach(edu => {
      const note = [edu.score, edu.affiliate && `Affiliated with ${edu.affiliate}`].filter(Boolean).join('. ');
      lines.appendChild(entry(edu.degree, meta(edu.institution, edu.years, edu.location), note));
    });
    lines.appendChild(line(null));
  }

  // Awards
  if (d.awards && d.awards.length) {
    lines.appendChild(line(section('Awards')));
    d.awards.forEach(award => lines.appendChild(entry(award.title, meta(award.issuer, award.year), award.detail)));
    lines.appendChild(line(null));
  }

  // Languages
  if (d.languages && d.languages.length) {
    lines.appendChild(line(section('Languages')));
    lines.appendChild(line(el('div', { className: 'pub-authors' }, d.languages.join(', '))));
    lines.appendChild(line(null));
  }

  // Links
  lines.appendChild(line(section('Links')));
  const linkRow = badges(d.links);
  d.links.forEach((l, i) => {
    if (!l.scrambled) return;
    linkRow.children[i].addEventListener('click', e => {
      e.preventDefault();
      const s = l.scrambled;
      const mid = Math.ceil(s.length / 2);
      const evens = s.slice(0, mid);
      const odds = s.slice(mid);
      let result = '';
      for (let i = 0; i < s.length; i++) {
        result += i % 2 === 0 ? evens[i >> 1] : odds[i >> 1];
      }
      window.location.href = 'mai' + 'lto:' + result;
    });
  });
  lines.appendChild(line(linkRow));
  lines.appendChild(line(null));

  // LLM disclaimer
  lines.appendChild(line(`<span class="cm">// WARNING: This website was generated by an LLM.</span>`));
  lines.appendChild(line(`<span class="cm">// It will only be maintained by LLMs — the author does not plan to learn web dev.</span>`));
  lines.appendChild(line(`<span class="cm">// Bugs? Blame the model, not me.</span>`));

  container.appendChild(lines);

  renderStatus(d.status_left, d.status_right_label, d.status_right_url);
  setTitlePath('~/about.hpp');
}

/* --- Publications Page --- */

async function renderPublications() {
  const d = await loadJSON('data/publications.json');
  const container = document.getElementById('content');
  if (!container) return;

  const lines = el('div', { className: 'lines' });

  lines.appendChild(line(`<span class="kw">#pragma once</span>`));
  lines.appendChild(line(null));
  lines.appendChild(line(`<h1>Publications</h1>`));
  lines.appendChild(line(`<span class="cm">// see also: <a href="${d.scholar_url}">Google Scholar</a></span>`));
  lines.appendChild(line(null));

  const byYear = {};
  d.papers.forEach(p => { (byYear[p.year] = byYear[p.year] || []).push(p); });
  const years = Object.keys(byYear).sort((a, b) => b - a);

  const controls = el('div', { className: 'pub-controls' });
  const filters = el('div', { className: 'year-filters' });
  const allPill = el('button', { className: 'year-pill active' }, 'all');
  filters.appendChild(allPill);
  years.forEach(year => {
    filters.appendChild(el('button', { className: 'year-pill' }, year));
  });
  controls.appendChild(filters);
  lines.appendChild(line(controls));

  const resultsContainer = el('div');
  const allPaperWraps = [];

  function renderPapers(filterYear, query) {
    resultsContainer.innerHTML = '';
    allPaperWraps.length = 0;
    const filteredYears = filterYear ? [filterYear] : years;

    filteredYears.forEach(year => {
      let papers = byYear[year];
      if (query) {
        papers = papers.filter(p =>
          p.title.toLowerCase().includes(query) ||
          p.authors.join(' ').toLowerCase().includes(query) ||
          p.venue.toLowerCase().includes(query)
        );
      }
      if (!papers.length) return;

      resultsContainer.appendChild(line(yearHeader(year)));

      papers.forEach(paper => {
        const wrap = el('div', { className: 'pub-entry' });
        const titleDiv = el('div', { className: 'pub-title' });
        if (paper.url) {
          titleDiv.appendChild(el('a', { href: paper.url }, paper.title));
        } else {
          titleDiv.textContent = paper.title;
        }
        wrap.appendChild(line(titleDiv));

        const authorsDiv = el('div', { className: 'pub-authors' });
        authorsDiv.innerHTML = paper.authors.map(a =>
          a.includes('Barbone') ? `<span class="me">${a}</span>` : a
        ).join(', ');
        wrap.appendChild(line(authorsDiv));

        const venueDiv = el('div', { className: 'pub-venue' });
        let venueHTML = `<span class="venue-name">${paper.venue}</span>`;
        if (paper.venue_note) venueHTML += ` (${paper.venue_note})`;
        venueHTML += `, <span class="venue-year">${paper.year}</span>`;
        venueDiv.innerHTML = venueHTML;
        wrap.appendChild(line(venueDiv));

        if (paper.links && paper.links.length) wrap.appendChild(line(badges(paper.links)));
        resultsContainer.appendChild(wrap);
      });
    });
  }

  let activeYear = null;

  // Year pill click handlers
  filters.addEventListener('click', e => {
    if (!e.target.classList.contains('year-pill')) return;
    filters.querySelectorAll('.year-pill').forEach(p => p.classList.remove('active'));
    e.target.classList.add('active');
    activeYear = e.target.textContent === 'all' ? null : e.target.textContent;
    renderPapers(activeYear, '');
  });

  lines.appendChild(resultsContainer);
  container.appendChild(lines);
  renderPapers(null, '');

  renderStatus(['marco_barbone', 'main', 'UTF-8'], 'Google Scholar', d.scholar_url);
  setTitlePath('~/papers.hpp');
}

/* --- Projects Page --- */

async function renderProjects() {
  const d = await loadJSON('data/projects.json');
  const container = document.getElementById('content');
  if (!container) return;

  const lines = el('div', { className: 'lines' });

  lines.appendChild(line(`<span class="kw">#pragma once</span>`));
  lines.appendChild(line(null));
  lines.appendChild(line(`<h1>Projects</h1>`));
  lines.appendChild(line(`<span class="cm">// see also: <a href="${d.github_url}">github.com/DiamonDinoia</a></span>`));
  lines.appendChild(line(null));

  d.projects.forEach(proj => {
    const wrap = entry(linkTo(proj.url, proj.name), null, proj.description);
    const langs = el('div');
    proj.langs.forEach(l => langs.appendChild(el('span', { className: 'badge badge-lang' }, l)));
    wrap.appendChild(line(langs));
    lines.appendChild(wrap);
  });

  container.appendChild(lines);

  renderStatus(['marco_barbone', 'main', 'UTF-8'], 'github.com/DiamonDinoia', d.github_url);
  setTitlePath('~/projects.hpp');
}

/* --- Talks Page --- */

async function renderTalks() {
  const d = await loadJSON('data/talks.json');
  const container = document.getElementById('content');
  if (!container) return;

  const lines = el('div', { className: 'lines' });

  lines.appendChild(line(`<span class="kw">#pragma once</span>`));
  lines.appendChild(line(null));
  lines.appendChild(line('<h1>Talks & Lectures</h1>'));
  lines.appendChild(line(null));

  if (d.talks && d.talks.length) {
    lines.appendChild(line(section('Talks')));
    const byYear = {};
    d.talks.forEach(t => { (byYear[t.year] = byYear[t.year] || []).push(t); });
    Object.keys(byYear).sort((a, b) => b - a).forEach(year => {
      lines.appendChild(line(yearHeader(year)));
      byYear[year].forEach(talk => {
        const where = [talk.event, talk.org].filter(Boolean).join(', ');
        lines.appendChild(entry(linkTo(talk.url, talk.title), meta(where, talk.date, talk.type), null, talk.links));
      });
    });
    lines.appendChild(line(null));
  }

  if (d.lectures && d.lectures.length) {
    lines.appendChild(line(section('Teaching')));
    d.lectures.forEach(lec => {
      lines.appendChild(entry(linkTo(lec.url, lec.title), meta(lec.org, null, lec.location), null, lec.links));
    });
  }

  container.appendChild(lines);

  renderStatus(['marco_barbone', 'main', 'UTF-8'], '', '');
  setTitlePath('~/talks.hpp');
}

/* --- Personal Page --- */

async function renderPersonal(file = 'data/personal.json', title = 'Personal', path = '~/personal.hpp') {
  const d = await loadJSON(file);
  const container = document.getElementById('content');
  if (!container) return;

  const lines = el('div', { className: 'lines' });

  lines.appendChild(line(`<span class="kw">#pragma once</span>`));
  lines.appendChild(line(null));
  lines.appendChild(line(`<h1>${title}</h1>`));
  lines.appendChild(line(`<p class="cm">// ${d.headline}</p>`));
  lines.appendChild(line(null));

  d.sections.forEach(sec => {
    lines.appendChild(line(section(sec.title)));
    if (sec.content) {
      lines.appendChild(line(`<p>${sec.content}</p>`));
    }

    (sec.items || []).forEach(item => {
      if (item.type === 'quote') {
        lines.appendChild(line(`<span class="cm">// ${item.text}</span>`));
      } else if (item.type === 'text') {
        lines.appendChild(line(`<p>${item.text}</p>`));
      } else if (item.type === 'image') {
        lines.appendChild(line(`<img src="${item.src}" alt="${item.alt || ''}" style="max-width:100%;border-radius:6px;border:1px solid var(--border);">`));
      } else if (item.type === 'link') {
        lines.appendChild(line(`<a href="${item.url}">${item.text}</a>`));
      } else if (item.struct === 'Item') {
        // Plain title, then each url as "(label)", so every shop link is named.
        const [first, ...rest] = item.fields;
        const by = rest.filter(f => !f.url).map(f => f.value).join(', ');
        const links = rest.filter(f => f.url).map(f => `(<a href="${f.url}">${f.value}</a>)`).join(' ');
        lines.appendChild(entry(`${first.value} ${links}`, meta(null, by)));
      } else if (item.type === 'struct') {
        // First field is the title, the field with a url is its link, the rest are the date line.
        const [first, ...rest] = item.fields;
        const link = item.fields.find(f => f.url);
        const when = rest.filter(f => !f.url).map(f => f.value).join(', ');
        lines.appendChild(entry(linkTo(link && link.url, first.value), meta(null, when)));
      }
    });
    lines.appendChild(line(null));
  });

  container.appendChild(lines);

  renderStatus(['marco_barbone', 'main', 'UTF-8'], 'work in progress', '');
  setTitlePath(path);
}

/* --- Blog Page --- */
async function renderBlog() {
  const posts = await loadJSON('data/blog.json');
  const container = document.getElementById('content');
  if (!container) return;

  const lines = el('div', { className: 'lines' });
  lines.appendChild(line(`<span class="kw">#pragma once</span>`));
  lines.appendChild(line(null));
  lines.appendChild(line(`<h1>Blog</h1>`));
  setTitlePath('~/blog.hpp');

  const slug = new URLSearchParams(location.search).get('post');
  if (!slug) {
    posts.forEach(p => {
      lines.appendChild(entry(linkTo(`blog.html?post=${p.slug}`, p.title), meta(null, p.date)));
    });
  } else {
    const post = posts.find(p => p.slug === slug);
    if (!post) {
      lines.appendChild(line(`<span class="cm">// post not found: ${slug}</span>`));
    } else {
      const res = await fetch(post.md);
      // Strip the YAML front matter: the block between the first two '---' lines.
      const body = (await res.text()).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
      const article = el('div', { className: 'article', html: marked.parse(body) });
      // Relative URLs in the markdown are relative to the md file's folder.
      const base = post.md.slice(0, post.md.lastIndexOf('/') + 1);
      article.querySelectorAll('img, a').forEach(node => {
        const attr = node.tagName === 'IMG' ? 'src' : 'href';
        const url = node.getAttribute(attr);
        if (url && !/^(https?:|#|\/|mailto:)/.test(url)) node.setAttribute(attr, base + url);
      });
      // A click on a figure opens the full-size SVG.
      article.querySelectorAll('img').forEach(img => {
        if (img.closest('a')) return;
        const a = el('a', { href: img.getAttribute('src'), target: '_blank', rel: 'noopener' });
        img.replaceWith(a);
        a.appendChild(img);
      });
      lines.appendChild(line(article));
      setTitlePath('~/blog/' + slug + '.md');
    }
  }

  container.appendChild(lines);
  renderStatus(['marco_barbone', 'main', 'UTF-8'], '', '');
}

/* --- Status Bar --- */

function renderStatus(left, rightLabel, rightUrl) {
  const bar = document.getElementById('status-bar');
  if (!bar) return;

  const sl = el('div', { className: 'status-left' });
  left.forEach(s => sl.appendChild(el('span', null, s)));

  const sr = el('div', { className: 'status-right' });
  sr.appendChild(el('a', { href: '/tilt-rush/privacy-policy/' }, 'Tilt Rush privacy'));
  if (rightUrl) {
    sr.appendChild(el('a', { href: rightUrl }, rightLabel));
  } else {
    sr.appendChild(el('span', null, rightLabel));
  }

  bar.appendChild(sl);
  bar.appendChild(sr);
}

function setTitlePath(path) {
  const el = document.getElementById('title-path');
  if (el) el.textContent = `marco_barbone — ${path}`;
}
