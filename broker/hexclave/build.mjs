// Hexclave 34561765a0ea9a1aabadb39c5bca6d57ab1d6c83 ships a prebuilt
// dashboard. Add one native category to its user page without rebuilding
// auth, changing login, or deploying an independent admin API.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Script } from 'node:vm';

const [input, output, project] = process.argv.slice(2);
if (!input || !output || input === output || !/^[a-z0-9-]{1,80}$/i.test(project ?? '')) {
  throw new Error('Usage: bun build.mjs INPUT_CHUNK OUTPUT_DIRECTORY PROJECT_ID');
}
let page = await readFile(input, 'utf8');
if (createHash('sha256').update(page).digest('hex') !== 'fbd304e33de7d6ad40a8bad05d46b45e1ef3bf0b5c56415f631b486b83923632') {
  throw new Error('Unexpected Hexclave user page. Review the new release before updating the adapter.');
}
const source = await readFile(new URL('./PanecastAccessHours.jsx', import.meta.url), 'utf8');
const jsx = new Bun.Transpiler({ loader: 'jsx', tsconfig: { compilerOptions: { jsx: 'react' } } });
const component = jsx.transformSync(source.replace('export function PanecastAccessHours', 'function PanecastAccessHours'));
function replaceOnce(before, after) {
  if (page.split(before).length !== 2) throw new Error('Unexpected user page structure');
  page = page.replace(before, () => after);
}
// R.f is the page's CalendarIcon, L is React and v.K is its design system Button.
const tabs = 'let tS=[{id:"authentication",label:"Authentication",appId:"authentication"},';
replaceOnce(tabs, component + tabs + '{id:"panecast",label:"Panecast 防沉迷",appId:null,icon:R.f},');
replaceOnce('tS.filter(e=>null===e.appId||', 'tS.filter(e=>"panecast"===e.id?a.projectId===' + JSON.stringify(project) + ':null===e.appId||');
replaceOnce('[i.apps.installed]),p=r.get("tab")', '[i.apps.installed,a.projectId]),p=r.get("tab")');
const metadata = '"metadata"===x&&(0,t.jsx)(u.f,{entityName:"user"';
replaceOnce(metadata, '"panecast"===x&&(0,t.jsx)(PanecastAccessHours,{React:L,Button:v.K,user:e},e.id),' + metadata);
new Script(page);
// Keep the same filename length for Next's streamed responses. Only this
// project's user details reference the versioned page. All other project
// pages, authentication routes and the original immutable asset stay intact.
const filename = 'pc' + createHash('sha256').update(page).digest('hex').slice(0, 11) + '.js';
const location = `location = /_next/static/chunks/${filename} {
    alias /opt/cmux-cloud-test/panecast-hours/${filename};
    default_type application/javascript;
    add_header Cache-Control "public, max-age=31536000, immutable";
    add_header X-Content-Type-Options nosniff;
}
location ~ ^/projects/${project}/users/[^/]+$ {
    proxy_pass http://127.0.0.1:28101;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Connection "";
    proxy_set_header Accept-Encoding "";
    proxy_read_timeout 60s;
    sub_filter_types text/x-component;
    sub_filter_once off;
    include /opt/cmux-cloud-test/panecast-dashboard/profile-*.conf;
    sub_filter 'static/chunks/2l5gl6fuxr4tl.js' 'static/chunks/${filename}';
}
`;
await mkdir(output);
await writeFile(join(output, filename), page);
await writeFile(join(output, 'locations.conf'), location);
console.log(filename);
