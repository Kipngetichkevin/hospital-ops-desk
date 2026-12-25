# Hospital Ops Desk

A Windows desktop app for daily hospital operations: reporting faults, handling system downtime, and signing people in and out at the gate. It works on a local network without internet.

![Home screen with sample data](docs/1-home.png)

**Status: prototype.** All data shown is made up. This is a personal project. It is not an official system of any hospital, and it is not connected to any government or health record system.

## What it does

- **Report:** staff report faulty medical equipment, records system problems, and computer or network faults. Equipment is identified by ward or office.
- **Problems:** the repair and ICT teams assign, update and close reports. Managers can copy a summary.
- **System is down:** tracks downtime, gives draft steps to follow, and counts paper records still to be entered.
- **Gate:** signs visitors, staff and contractors in and out, and records equipment leaving. Patients use a numbered gate card, so no names are stored. Outpatients sign in and out with the card. Inpatients sign in, but can only be signed out with a printed, stamped gate pass. Anyone without one is recorded and the ward is called; nobody is held by force. Wards can alert the gate when an inpatient is missing.

## Screenshots

| Report a problem | Problems |
|---|---|
| ![Reporting a faulty patient monitor](docs/2-report.png) | ![List of open problems](docs/3-problems.png) |

| Gate | System is down |
|---|---|
| ![Checking an inpatient's stamped gate pass](docs/4-gate.png) | ![Downtime steps and paper record count](docs/5-downtime.png) |

## How it is built

- **Page:** plain HTML, CSS and JavaScript, with no framework
- **Server:** Node.js built-in modules only
- **Desktop app:** Electron, with an NSIS setup file
- **Working offline:** each computer keeps its changes and sends them, record by record, when it reconnects

## Install it (Windows)

Build the setup file (see below), then run `Hospital Ops Desk Setup 1.0.0.exe`. It needs 64-bit Windows 10 or newer. It needs no internet, Node.js or online hosting. If the computer has a drive D, it installs in `D:\Apps\Hospital Ops Desk`.

The first time it opens, choose how the computer will be used:

- **Only this computer:** for trying it.
- **Main computer:** keeps the records and shows the address and access code for the others. Choose this on one computer only.
- **Connect to the main computer:** for the wards, the gate and other offices.

Change this later in **App > Settings**. On the main computer, closing the window keeps the app running beside the clock so others can keep using it. To stop it, choose **App > Stop and close**.

If Windows Firewall asks, allow private networks only, and get approval from the hospital's ICT office first. If a computer loses its connection, keep the page open and carry on. Changes are sent when it reconnects.

## Run it from the code

- Demo with sample data: double-click `index.html`.
- App: `npm install`, then `npm start`.
- Without the app: `start.bat` or `start-network.bat` (needs Node.js). These keep separate records in this project's `data` folder.
- Build the setup file: install NSIS 3 so that `makensis` works in PowerShell, then `npm run build`. The result is in `dist`.

## Records and backups

- The app keeps records in `D:\Hospital Ops Desk Data\records`, or in `%APPDATA%\Hospital Ops Desk Data\records` if there is no drive D.
- The first save each day also keeps a copy in `backups`, for the last 30 days that were used.
- Use **App > Settings > Save a backup copy** to save one on a USB drive. Backups on the same computer are lost if it fails.
- To restore, stop the app and replace `data.json` with a backup.
- Removing the app does not delete the records.
- Never upload records to GitHub.
- To show the names your staff know, add `names.json` to the records folder, for example `{ "recordsSystem": "Our system", "insurance": "Our insurer" }`.

## Where to change things

Everything is in `index.html`. Near the start of the `<script>` section:

| Name | What it holds |
|---|---|
| `D` | Wards and offices |
| `E` | Medical equipment in each ward |
| `C` | Computers and network devices in each ward or office |
| `T` | Problem types, device names and faults |
| `S1`, `S2` | Downtime steps |
| `LATE` | Gate time limits, in hours |

## Limits

- There is one shared access code, not a login for each person. Anyone with the code can change or delete records.
- Records and the access code travel over the hospital network without encryption.
- The records file on the main PC is not encrypted, so protect that PC with a Windows password.
- Do not enter real patient, visitor or staff details until the hospital approves it.
- The downtime steps are a draft and need hospital approval.

## Needed for real use

1. A login and role for each person, with a record of who changed what
2. Encryption (HTTPS) on the hospital network
3. A main PC with a UPS, and backups kept somewhere else
4. SMS or WhatsApp alerts, which need internet or a GSM modem
5. A data protection review, and a rule for how long to keep records
