import React from 'react';
import { createRoot } from 'react-dom/client';
import { FileRouter } from '@instinct/files';
import { App, SplashGate } from './App';
import './style.css';
import './nexus-d.css';

createRoot(document.getElementById('root')!).render(<FileRouter><SplashGate /><App /></FileRouter>);

// المتصفح ميرجعش مكان تمرير قديم مع أول تحميل أو مع الرجوع للصفحة
if ('scrollRestoration' in history) {
  try { history.scrollRestoration = 'manual'; } catch { /* تجاهل */ }
}

// PWA: register service worker (offline shell + faster loads; harmless if unsupported)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  });
}
