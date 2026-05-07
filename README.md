# Flow Image Automator

A Chrome extension to batch generate and download images using Google Flow (https://labs.google/fx/tools/flow).

## Features
- **Batch Generation:** Enter multiple prompts or upload a `.txt` file with line-separated prompts.
- **Automated Workflow:** The extension automatically enters the prompts, clicks generate, and waits for the images.
- **Bulk Download:** Download all generated images as a ZIP file with a single click.
- **Customizable Wait Time:** Adjust the wait time between generations based on the complexity of your prompts.
- **Side Panel UI:** Runs as a persistent side panel, so you can monitor progress while the Flow tab generates images.
- **CDP Trusted Click:** Uses Chrome DevTools Protocol to dispatch browser-level trusted mouse events, bypassing `isTrusted` checks on the Generate button.
- **Duplicate Detection:** Automatically skips duplicate images to ensure accurate collection counts.

## How to Use
1. **Install the Extension:**
   - Clone or download this repository.
   - Go to `chrome://extensions/` in your Chrome browser.
   - Enable **Developer mode** in the top right corner.
   - Click **Load unpacked** and select the folder containing this extension's files.
2. **Open Google Flow:**
   - Navigate to [Google Flow](https://labs.google/fx/tools/flow) in a new tab.
   - Open or create a project.
   - Ensure you are logged in.
3. **Run Automator:**
   - Click on the extension icon in your Chrome toolbar to open the side panel.
   - Enter your prompts in the text area (one per line) or upload a `.txt` file.
   - Adjust the **Wait Time** if necessary.
   - Click the **Start** button.
   - A blue bar saying *"Flow Image Automator is debugging this browser"* will appear — this is normal and required for trusted click simulation.
4. **Download Images:**
   - Once all prompts are completed, click the **Download** button to save all images as `flow_images.zip`.

## Architecture
| File | Role |
|---|---|
| `manifest.json` | Extension config (MV3), permissions including `debugger` |
| `background.js` | Service worker — CDP trusted click/key dispatch via `chrome.debugger` |
| `content.js` | Injected into Flow pages — automation loop, Slate.js text injection, image collection |
| `popup.html/js` | Side panel UI — prompt input, progress tracking, ZIP download |

## Note
- The Google Flow tab must be kept open and visible during the generation process.
- Chrome DevTools (F12) must be **closed** on the Flow tab, as only one debugger can attach at a time.
- The `debugger` permission is required to simulate trusted mouse clicks that bypass Google Flow's `isTrusted` event validation.
