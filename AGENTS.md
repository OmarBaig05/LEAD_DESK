# Repository Guidelines

## Project Structure & Module Organization

LeadDesk is a Windows-first local outreach workspace using FastAPI, SQLite, React, TypeScript, Vite, and Tailwind CSS.

- `backend/main.py` defines API routes, database access, and history. `data_service.py` handles CSV/XLSX parsing, export, and link validation. `operations.py` implements merges, filtering, and data cleanup.
- `frontend/src/main.tsx` contains the application and table. `common.tsx` provides shared types, API helpers, and controls. `panels.tsx` and `dialogs.tsx` contain UI workflows. Styles are in `style.css`.
- Backend tests live in `backend/tests/` and browser tests in `frontend/tests/`. The frontend build is generated in `frontend/dist/`. Local datasets are stored in `data/leaddesk.sqlite3`.

## Build, Test, and Development Commands

Use Python 3.11+ and Node.js 20+.

- `./setup.bat` installs dependencies, creates `.venv`, and builds the frontend.
- `./start.bat` launches the built application at `http://127.0.0.1:8000`.
- From the root, run `.venv/Scripts/python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload` for backend development.
- From `frontend/`, run `npm.cmd run dev` for the Vite development server or `npm.cmd run build` for TypeScript checking and a production build.

## Coding Style & Naming Conventions

Use four-space indentation in Python and application TSX files. Follow the surrounding formatting in tests and configuration. Use `snake_case` for Python functions and variables, `PascalCase` for React components and types, and `camelCase` for TypeScript functions and variables. Reuse the existing API helpers and shared CSS theme variables. TypeScript strict mode is enabled, and no dedicated linter or formatter is configured.

## Testing Guidelines

- Run `.venv/Scripts/python.exe -m pytest backend/tests -q` from the root. Name Python tests `test_*.py` with `test_*` functions.
- Install Google Chrome, activate `.venv`, and run `npm.cmd run test:e2e` from `frontend/` after building. Name Playwright tests `*.spec.ts`.
- Use synthetic fixtures and isolated databases. Cover affected workflows, including imports, merges, tracking, and undo. Browser launches are mocked in tests. No numerical coverage threshold is configured.

## Commit & Pull Request Guidelines

Git history is unavailable in this checkout. Prefer concise, imperative commit subjects such as `Fix merge preview`. In pull requests, describe the behavior change, link relevant issues, report test results, and attach screenshots for visible UI changes.

## Security & Local Data

Keep the server bound to loopback and preserve origin checks and the `X-LeadDesk: local` header for mutations. Preserve source workbooks, validate link destinations, and exclude private datasets, spreadsheets, databases, and generated files from commits.
