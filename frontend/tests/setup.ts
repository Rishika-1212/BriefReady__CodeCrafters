import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
window.scrollTo = () => undefined;
Element.prototype.scrollTo = () => undefined;
Element.prototype.scrollIntoView = () => undefined;
afterEach(() => { cleanup(); localStorage.clear(); });
