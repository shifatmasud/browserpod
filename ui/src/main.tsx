import React from 'react'; import { createRoot } from 'react-dom/client'; import { MotionConfig } from 'framer-motion'; import App from './App'; import './styles.css';
import { applyShadeTokens } from './theme';
applyShadeTokens(document.documentElement, (new URLSearchParams(location.search).get('theme') as any) || 'system');
createRoot(document.getElementById('root')!).render(<React.StrictMode><MotionConfig reducedMotion="user"><App/></MotionConfig></React.StrictMode>);
