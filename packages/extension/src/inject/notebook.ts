import { createNotebookAdapter } from '../adapters/notebookFrame';
import { install } from './install';

declare const __BUILD__: string;
install(window, 'kkh.notebook', __BUILD__, () => createNotebookAdapter(window));
