import { createPageAdapter } from '../adapters/kagglePage';
import { install } from './install';

declare const __BUILD__: string;
install(window, 'kkh.page', __BUILD__, (previous) => createPageAdapter(window, { previous }));
