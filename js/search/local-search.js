(function () {
  'use strict';

  var CACHE_PREFIX = 'search_cache_v3:';
  var CACHE_TTL_MS = 5 * 60 * 1000;
  var MAX_RESULTS = 20;

  var searchData = null;
  var searchPromise = null;

  function resolveSearchPath(rawPath) {
    var clean = String(rawPath || '/search.json');
    if (clean.startsWith('/')) {
      clean = clean.substring(1);
    }
    var root = (typeof ctx !== 'undefined' && ctx.root) ? ctx.root : '/';
    return root + clean;
  }

  function normalizeItemPath(rawPath) {
    return String(rawPath || '')
      .replace(/^\/\//, '/')
      .replace(/\/?index\.html$/, '/')
      .replace(/\.html$/, '/');
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function readCache(cacheKey) {
    try {
      var raw = localStorage.getItem(cacheKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.data)) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function writeCache(cacheKey, data) {
    try {
      localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: data }));
    } catch (e) {
      // Ignore storage quota / private mode failures.
    }
  }

  function loadSearchData(path, onRefresh) {
    var cacheKey = CACHE_PREFIX + path;
    if (searchData) {
      return Promise.resolve(searchData);
    }

    var cached = readCache(cacheKey);
    if (cached && cached.data.length > 0) {
      searchData = cached.data;
      if (Date.now() - cached.ts > CACHE_TTL_MS && !searchPromise) {
        searchPromise = fetch(path, { cache: 'no-cache' })
          .then(function (res) { return res.ok ? res.json() : null; })
          .then(function (json) {
            if (Array.isArray(json)) {
              searchData = json;
              writeCache(cacheKey, json);
              if (typeof onRefresh === 'function') onRefresh(json);
            }
            searchPromise = null;
            return searchData;
          })
          .catch(function () {
            searchPromise = null;
            return searchData;
          });
      }
      return Promise.resolve(searchData);
    }

    if (searchPromise) {
      return searchPromise;
    }

    searchPromise = fetch(path)
      .then(function (res) { return res.ok ? res.json() : []; })
      .then(function (json) {
        searchData = Array.isArray(json) ? json : [];
        if (searchData.length > 0) {
          writeCache(cacheKey, searchData);
        }
        searchPromise = null;
        return searchData;
      })
      .catch(function () {
        searchPromise = null;
        return searchData || [];
      });

    return searchPromise;
  }

  function appendHighlighted(container, text, keywords, tagName) {
    var value = String(text || '');
    if (!value || !keywords.length) {
      container.appendChild(document.createTextNode(value));
      return;
    }
    var regex = new RegExp('(' + keywords.map(escapeRegExp).join('|') + ')', 'gi');
    var parts = value.split(regex);
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (!part) continue;
      if (i % 2 === 1) {
        var el = document.createElement(tagName || 'mark');
        el.className = 'search-keyword';
        el.textContent = part;
        container.appendChild(el);
      } else {
        container.appendChild(document.createTextNode(part));
      }
    }
  }

  function buildSnippet(content, description, metaText, keywords) {
    var text = String(content || '').trim();
    if (!text) {
      return String(description || metaText || '').trim();
    }
    var lower = text.toLowerCase();
    var first = -1;
    for (var i = 0; i < keywords.length; i++) {
      var idx = lower.indexOf(keywords[i]);
      if (idx >= 0 && (first < 0 || idx < first)) {
        first = idx;
      }
    }
    if (first < 0) {
      var fallback = String(description || text).trim();
      return fallback.length > 110 ? fallback.slice(0, 110) + '...' : fallback;
    }
    var start = Math.max(0, first - 24);
    var end = Math.min(text.length, first + 96);
    var prefix = start > 0 ? '...' : '';
    var suffix = end < text.length ? '...' : '';
    return prefix + text.slice(start, end) + suffix;
  }

  function initLocalSearch() {
    var input = document.getElementById('search-input');
    var wrapper = document.getElementById('search-wrapper');
    var result = document.getElementById('search-result');
    if (!input || !wrapper || !result || input._localSearchBound) return;
    input._localSearchBound = true;

    var selectedIndex = -1;
    var searchPath = resolveSearchPath(typeof ctx !== 'undefined' && ctx.search ? ctx.search.path : '/search.json');

    function updateSelection(anchors) {
      for (var i = 0; i < anchors.length; i++) {
        anchors[i].classList.toggle('is-selected', i === selectedIndex);
      }
      if (selectedIndex >= 0 && anchors[selectedIndex]) {
        anchors[selectedIndex].scrollIntoView({ block: 'nearest' });
      }
    }

    function render(data) {
      var rawQuery = input.value.trim();
      var query = rawQuery.toLowerCase();
      selectedIndex = -1;
      result.textContent = '';

      if (!query) {
        wrapper.setAttribute('searching', 'false');
        wrapper.classList.remove('noresult');
        result.removeAttribute('data-result-count');
        return;
      }

      wrapper.setAttribute('searching', 'true');
      var filter = input.getAttribute('data-filter') || '';
      var keywords = query.split(/\s+/).filter(Boolean);
      var hits = [];

      for (var i = 0; i < data.length; i++) {
        var item = data[i];
        var itemPath = normalizeItemPath(item.path);
        if (filter && itemPath.indexOf(filter) < 0) continue;

        var title = String(item.title || 'Untitled').trim();
        var titleLower = title.toLowerCase();
        var content = String(item.content || '');
        var contentLower = content.toLowerCase();
        var description = String(item.description || '');
        var descLower = description.toLowerCase();
        var tags = Array.isArray(item.tags) ? item.tags.filter(Boolean).join(' ') : '';
        var categories = Array.isArray(item.categories) ? item.categories.filter(Boolean).join(' ') : '';
        var metaText = [tags, categories].filter(Boolean).join(' ');
        var metaLower = metaText.toLowerCase();

        // Require ALL keywords (AND) across title, description, tags/categories, and content.
        var allMatched = true;
        var rank = 0;
        for (var k = 0; k < keywords.length; k++) {
          var kw = keywords[k];
          var inTitle = titleLower.indexOf(kw) >= 0;
          var inMeta = metaLower.indexOf(kw) >= 0;
          var inDesc = descLower.indexOf(kw) >= 0;
          var inContent = contentLower.indexOf(kw) >= 0;
          if (!inTitle && !inMeta && !inDesc && !inContent) {
            allMatched = false;
            break;
          }
          if (inTitle) rank += 5;
          if (inMeta) rank += 3;
          if (inDesc) rank += 2;
          if (inContent) rank += 1;
        }
        if (!allMatched) continue;

        if (titleLower === query) rank += 10;
        else if (titleLower.indexOf(query) >= 0) rank += 4;

        hits.push({
          rank: rank,
          title: title,
          path: itemPath,
          snippet: buildSnippet(content, description, metaText, keywords),
        });
      }

      if (hits.length === 0) {
        wrapper.classList.add('noresult');
        result.setAttribute('data-result-count', '0');
        return;
      }

      hits.sort(function (a, b) {
        return b.rank - a.rank || a.title.localeCompare(b.title, 'zh-CN');
      });

      var shown = hits.slice(0, MAX_RESULTS);
      var countLabel = hits.length > MAX_RESULTS
        ? (shown.length + ' / ' + hits.length)
        : String(hits.length);
      result.setAttribute('data-result-count', countLabel);

      var ul = document.createElement('ul');
      ul.className = 'search-result-list';

      for (var j = 0; j < shown.length; j++) {
        var hit = shown[j];
        var li = document.createElement('li');
        var a = document.createElement('a');
        a.href = hit.path;

        var titleSpan = document.createElement('span');
        titleSpan.className = 'search-result-title';
        appendHighlighted(titleSpan, hit.title, keywords, 'mark');
        a.appendChild(titleSpan);

        if (hit.snippet) {
          var p = document.createElement('p');
          p.className = 'search-result-content';
          appendHighlighted(p, hit.snippet, keywords, 'span');
          a.appendChild(p);
        }

        li.appendChild(a);
        ul.appendChild(li);
      }

      wrapper.classList.remove('noresult');
      result.appendChild(ul);
    }

    function triggerSearch() {
      loadSearchData(searchPath, function (freshData) {
        if (input.value.trim().length > 0) {
          render(freshData);
        }
      }).then(render);
    }

    input.addEventListener('focus', function () {
      loadSearchData(searchPath).then(function (data) {
        if (input.value.trim().length > 0) {
          render(data);
        }
      });
    });

    input.addEventListener('input', triggerSearch);

    input.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        input.value = '';
        render([]);
        input.blur();
        return;
      }

      var anchors = Array.prototype.slice.call(result.querySelectorAll('.search-result-list li a'));
      if (event.key === 'ArrowDown') {
        if (!anchors.length) return;
        event.preventDefault();
        selectedIndex = (selectedIndex + 1) % anchors.length;
        updateSelection(anchors);
      } else if (event.key === 'ArrowUp') {
        if (!anchors.length) return;
        event.preventDefault();
        selectedIndex = selectedIndex <= 0 ? anchors.length - 1 : selectedIndex - 1;
        updateSelection(anchors);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        var target = selectedIndex >= 0 ? anchors[selectedIndex] : anchors[0];
        if (target && target.href) {
          window.location.href = target.href;
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLocalSearch, { once: true });
  } else {
    initLocalSearch();
  }
})();
