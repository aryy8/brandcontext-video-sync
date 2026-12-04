import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ControllerPage } from './pages/ControllerPage';
import { DisplayPage } from './pages/DisplayPage';
import { HomePage } from './pages/HomePage';
import './styles.css';

function route() {
  const path = location.pathname;
  if (path.startsWith('/controller')) return <ControllerPage />;
  if (path.startsWith('/display')) return <DisplayPage />;
  return <HomePage />;
}

createRoot(document.getElementById('root')!).render(<StrictMode>{route()}</StrictMode>);
