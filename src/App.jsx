import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  Suspense,
  lazy
} from 'react';


// --- Config ---

const API_BASE = 'https://dummyjson.com';

const PAGE_LIMIT = 20; // small pages improve UX & Web Vitals

const STORAGE_KEY = 'todoPages-v1';



// Lazy load categorized view to cut initial bundle

const CategorizedView = lazy(() => Promise.resolve({ default: CategorizedViewImpl }));



// --- Utilities: localStorage-backed page cache ---

function loadCacheFromStorage() {

  try {

    const raw = localStorage.getItem(STORAGE_KEY);

    return raw ? JSON.parse(raw) : { pages: {}, total: null };

  } catch {

    return { pages: {}, total: null };

  }

}



function saveCacheToStorage(cache) {

  try {

    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));

  } catch {

    /* storage may be full; fail silently */

  }

}



// --- API handling ---

async function apiFetchTodos(limit, skip) {

  const url = `${API_BASE}/todos?limit=${limit}&skip=${skip}`;

  const res = await fetch(url);

  if (!res.ok) throw new Error(`Fetch failed: ${res.status}`);

  return res.json(); // { todos, total, skip, limit }

}



async function apiUpdateTodoCompleted(id, completed) {

  // DummyJSON supports PUT/PATCH on /todos/:id

  // We'll use PATCH to toggle `completed`.

  const res = await fetch(`${API_BASE}/todos/${id}`, {

    method: 'PATCH',

    headers: { 'Content-Type': 'application/json' },

    body: JSON.stringify({ completed }),

  });

  if (!res.ok) throw new Error(`Update failed: ${res.status}`);

  return res.json();

}



// --- Hook: Todos with page caching, infinite scroll, optimistic updates ---

function useTodos({ initialLimit = PAGE_LIMIT } = {}) {

  const [cache, setCache] = useState(() => loadCacheFromStorage()); // { pages: {skip: []}, total }

  const [limit] = useState(initialLimit);

  const [skip, setSkip] = useState(() => {

    const cachedSkips = Object.keys(cache.pages).map(Number).sort((a, b) => a - b);

    return cachedSkips.length ? Math.max(...cachedSkips) + limit : 0;

  });

  const [loading, setLoading] = useState(false);

  const [error, setError] = useState(null);



  // Merge cached pages into one array; memoized by cache.pages reference

  const allTodos = useMemo(() => {

    const orderedSkips = Object.keys(cache.pages).map(Number).sort((a, b) => a - b);

    const merged = [];

    for (const s of orderedSkips) merged.push(...(cache.pages[s] || []));

    return merged;

  }, [cache.pages]);



  const hasMore = useMemo(() => {

    const total = cache.total ?? Infinity;

    return allTodos.length < total;

  }, [allTodos.length, cache.total]);



  // Client-side search (debounced externally)

  const searchTodos = useCallback((query) => {

    const q = query.trim().toLowerCase();

    if (!q) return allTodos;

    return allTodos.filter(t => String(t.todo || '').toLowerCase().includes(q));

  }, [allTodos]);



  const fetchNextPage = useCallback(async () => {

    if (loading || !hasMore) return;

    setLoading(true);

    setError(null);

    try {

      // If page already cached, just advance skip

      if (cache.pages[skip]) {

        setSkip(prev => prev + limit);

        return;

      }

      const data = await apiFetchTodos(limit, skip);

      setCache(prev => {

        const next = {

          pages: { ...prev.pages, [skip]: data.todos },

          total: data.total ?? prev.total,

        };

        saveCacheToStorage(next);

        return next;

      });

      setSkip(prev => prev + limit);

    } catch (e) {

      console.error(e);

      setError(e.message || 'Failed to fetch');

    } finally {

      setLoading(false);

    }

  }, [cache.pages, hasMore, limit, loading, skip]);



  const refetchPage = useCallback(async (pageSkip) => {

    // Optional: re-fetch a particular page (e.g., after edits), with cache overwrite

    try {

      const data = await apiFetchTodos(limit, pageSkip);

      setCache(prev => {

        const next = { pages: { ...prev.pages, [pageSkip]: data.todos }, total: data.total ?? prev.total };

        saveCacheToStorage(next);

        return next;

      });

    } catch (e) {

      console.error(e);

    }

  }, [limit]);



  // Optimistic toggle

  const toggleCompleted = useCallback(async (id, nextCompleted) => {

    // Update in cache first

    setCache(prev => {

      const newPages = { ...prev.pages };

      for (const key of Object.keys(newPages)) {

        const page = newPages[key].map(t => (t.id === id ? { ...t, completed: nextCompleted } : t));

        newPages[key] = page;

      }

      const next = { pages: newPages, total: prev.total };

      saveCacheToStorage(next);

      return next;

    });



    try {

      await apiUpdateTodoCompleted(id, nextCompleted);

      // Optionally revalidate one page where the item lives (skipped for performance)

    } catch (e) {

      // Rollback on error

      setCache(prev => {

        const newPages = { ...prev.pages };

        for (const key of Object.keys(newPages)) {

          const page = newPages[key].map(t => (t.id === id ? { ...t, completed: !nextCompleted } : t));

          newPages[key] = page;

        }

        const next = { pages: newPages, total: prev.total };

        saveCacheToStorage(next);

        return next;

      });

      console.error(e);

      setError('Update failed. Reverted.');

    }

  }, []);



  return {

    allTodos,

    hasMore,

    loading,

    error,

    fetchNextPage,

    toggleCompleted,

    searchTodos,

    refetchPage,

    limit,

  };

}



// --- Components ---



function Header({ view, setView, query, setQuery }) {

  return (

    <header className="header">

      <h1>Todo Explorer</h1>

      <div className="header-actions">

        <input

          className="search"

          type="search"

          placeholder="Search todos…"

          value={query}

          onChange={(e) => setQuery(e.target.value)}

          aria-label="Search todos"

        />

        <div className="tabs" role="tablist">

          <button

            role="tab"

            className={view === 'list' ? 'active' : ''}

            onClick={() => setView('list')}

          >

            List View

          </button>

          <button

            role="tab"

            className={view === 'categorized' ? 'active' : ''}

            onClick={() => setView('categorized')}

          >

            Categorized View

          </button>

        </div>

      </div>

    </header>

  );

}



const TodoItem = React.memo(function TodoItem({ todo, onToggle, draggable = false }) {

  const handleChange = useCallback(() => onToggle(todo.id, !todo.completed), [onToggle, todo.id, todo.completed]);



  const handleDragStart = useCallback((e) => {

    e.dataTransfer.setData('text/plain', String(todo.id));

    // tiny payload for performance

    e.dataTransfer.effectAllowed = 'move';

  }, [todo.id]);



  return (

    <div

      className="todo-item"

      draggable={draggable}

      onDragStart={draggable ? handleDragStart : undefined}

    >

      <label>

        <input type="checkbox" checked={!!todo.completed} onChange={handleChange} />

        <span className={todo.completed ? 'completed' : ''}>{todo.todo}</span>

      </label>

      <small className="meta">id: {todo.id} • user: {todo.userId}</small>

    </div>

  );

});



function ListView({ todos, onEndReached, loading, error, onToggle }) {

  const sentinelRef = useRef(null);



  // IntersectionObserver for infinite scroll (efficient & good for Web Vitals)

  useEffect(() => {

    const el = sentinelRef.current;

    if (!el) return;

    const observer = new IntersectionObserver(

      (entries) => {

        for (const entry of entries) {

          if (entry.isIntersecting) {

            onEndReached?.();

          }

        }

      },

      { rootMargin: '300px' } // prefetch before user reaches the end

    );

    observer.observe(el);

    return () => observer.disconnect();

  }, [onEndReached]);



  return (

    <section className="list-view">

      {todos.map((t) => (

        <TodoItem key={t.id} todo={t} onToggle={onToggle} draggable={false} />

      ))}

      <div ref={sentinelRef} className="sentinel" aria-hidden="true" />

      {loading && <div className="status">Loading…</div>}

      {error && <div className="status error">{error}</div>}

    </section>

  );

}



// --- Categorized View (lazy-loaded) ---

function CategorizedViewImpl({ todos, onToggle }) {

  const completed = useMemo(() => todos.filter(t => !!t.completed), [todos]);

  const pending = useMemo(() => todos.filter(t => !t.completed), [todos]);



  const handleDropTo = useCallback((targetCompleted, e) => {

    e.preventDefault();

    const idStr = e.dataTransfer.getData('text/plain');

    const id = Number(idStr);

    if (!id) return;

    onToggle(id, targetCompleted);

  }, [onToggle]);



  const allowDrop = useCallback((e) => e.preventDefault(), []);



  return (

    <section className="categorized-view">

      <div

        className="column"

        onDragOver={allowDrop}

        onDrop={(e) => handleDropTo(false, e)}

        aria-label="Pending todos"

      >

        <h2>Pending</h2>

        {pending.map((t) => (

          <TodoItem key={t.id} todo={t} onToggle={onToggle} draggable />

        ))}

        {pending.length === 0 && <p className="empty">No pending todos.</p>}

      </div>



      <div

        className="column"

        onDragOver={allowDrop}

        onDrop={(e) => handleDropTo(true, e)}

        aria-label="Completed todos"

      >

        <h2>Completed</h2>

        {completed.map((t) => (

          <TodoItem key={t.id} todo={t} onToggle={onToggle} draggable />

        ))}

        {completed.length === 0 && <p className="empty">No completed todos.</p>}

      </div>

    </section>

  );

}



export default function App() {

  const { allTodos, hasMore, loading, error, fetchNextPage, toggleCompleted, searchTodos, limit } = useTodos({ initialLimit: PAGE_LIMIT });



  // Debounced search

  const [query, setQuery] = useState('');

  const [debouncedQuery, setDebouncedQuery] = useState('');

  useEffect(() => {

    const id = setTimeout(() => setDebouncedQuery(query), 250);

    return () => clearTimeout(id);

  }, [query]);



  const filtered = useMemo(() => searchTodos(debouncedQuery), [debouncedQuery, searchTodos]);



  const [view, setView] = useState('list');



  const handleEndReached = useCallback(() => {

    if (!loading && hasMore) fetchNextPage();

  }, [fetchNextPage, hasMore, loading]);



  // Prefetch first page on mount if cache empty

  useEffect(() => {

    if (allTodos.length === 0 && !loading) fetchNextPage();

  }, []); // eslint-disable-line react-hooks/exhaustive-deps



  return (

    <div className="app">

      <Header view={view} setView={setView} query={query} setQuery={setQuery} />



      <main>

        {view === 'list' ? (

          <ListView

            todos={filtered}

            onEndReached={handleEndReached}

            loading={loading}

            error={error}

            onToggle={toggleCompleted}

          />

        ) : (

          <Suspense fallback={<div className="status">Loading view…</div>}>

            <CategorizedView todos={filtered} onToggle={toggleCompleted} />

          </Suspense>

        )}

      </main>



      <footer className="footer">

        <small>

          Page size: {limit} • Loaded: {allTodos.length} items

        </small>

      </footer>

    </div>

  );

}