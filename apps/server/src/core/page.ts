import { html } from 'hono/html'

/** A server-rendered page, for the screens a person reaches before they can sign in. Sizes are in rem, so it follows the reader's text size (APP-23). */
export function page(title: string, body: unknown) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="no-referrer" />
        <title>${title}</title>
        <style>
          body { font: 1rem/1.5 system-ui, sans-serif; max-width: 30rem; margin: 2rem auto; padding: 0 1rem; color-scheme: light dark; }
          label { display: block; margin: 1rem 0; }
          input { display: block; width: 100%; box-sizing: border-box; font: inherit; padding: 0.5rem; }
          button { font: inherit; padding: 0.5rem 1rem; }
          svg { display: block; max-width: 16rem; background: #fff; }
        </style>
      </head>
      <body>
        <main>
          <h1>${title}</h1>
          ${body}
        </main>
      </body>
    </html>`
}
