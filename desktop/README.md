# MindSpark Salary (desktop)

A desktop app for the salary sheets in the Laravel app one folder up. It signs in with the
same accounts as the website and talks to `/desktop/*` (`DesktopSalarySheetController` and
`DesktopListController`).

The window follows the Socibiz desktop app: a ribbon with an Event tab (brands, reporters,
officers, coordinators, promoters, positions, jobs and salary sheets), and each salary sheet
as a grid. People only see the lists their account has permission to view.

Approving sheets still happens on the website. Adding or editing brands, people and jobs
opens the website's form in a window.

| File in `renderer/` | What's in it |
| --- | --- |
| `core.js` | Shared helpers: building elements, formatting, dialogs, the search box |
| `ribbon.js` | The ribbon, tabs, menus and status bar |
| `lists.js` | The Event tab's lists |
| `sheet.js`, `sheet-dialogs.js` | The salary sheet grid and its boxes |
| `app.js` | Signing in, menu actions, start-up |
| `icons.js` | Font Awesome Free icons (CC BY 4.0) |

## How editing works

- Only draft and declined sheets can be edited. Submitting a sheet locks it.
- Editing needs the `edit salary sheets` permission, and new sheets need `create salary sheets`.
  Changing a day rate also needs `create` and `edit position wise salary rules`, and changing
  a job's allowances needs `manage job allowance rules`.
- Attendance pay is the day rate times the days worked. A sheet with no dates pays one day
  rate as a flat fee. Amounts already saved stay as they are until the days, position or rate
  change.
- Net pay = attendance pay + food + accommodation + allowances + expenses - held back.
  Total payout = net pay + coordination fees.
- If someone else saved the sheet in the meantime, saving is refused, so nobody's work is
  overwritten.

## Run

```bash
php artisan serve          # in the Laravel folder
npm install && npm start   # in this folder
```

The server address defaults to `http://localhost:8000`, or to the production site in released
builds. Change it under "Server address" on the sign-in screen.

## Build an installer

```bash
npm run build:mac   # dist/*.dmg (Apple Silicon)
npm run build:win   # dist/*.exe
```

Builds aren't signed with a developer certificate, so other computers will show a warning the
first time the app is opened.

## Release the app

Pushing a version tag builds the Windows `.exe` and the Apple Silicon Mac `.dmg` on GitHub and
publishes both on the Releases page. The tag sets the app's version, and the production
address is `SERVER_URL` in `.github/workflows/build-electron.yml`.

```bash
git tag v2.1.0
git push origin v2.1.0
```

To test the build without releasing, run "Build Electron App" from the Actions tab.
