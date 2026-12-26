declare module 'foliate-js/view.js' {
  export function makeBook(file: File | string): Promise<unknown>;
  export class View extends HTMLElement {}
}
