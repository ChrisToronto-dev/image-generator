# Flow Image Automator

A Chrome extension to batch generate and download images using Google Flow (https://labs.google/fx/tools/flow).

## Features
- **Batch Generation:** Enter multiple prompts or upload a `.txt` file with line-separated prompts.
- **Automated Workflow:** The extension automatically enters the prompts, clicks generate, and waits for the images.
- **Bulk Download:** Download all generated images with a single click.
- **Customizable Wait Time:** Adjust the wait time between generations based on the complexity of your prompts.

## How to Use
1. **Install the Extension:**
   - Clone or download this repository.
   - Go to `chrome://extensions/` in your Chrome browser.
   - Enable **Developer mode** in the top right corner.
   - Click **Load unpacked** and select the folder containing this extension's files.
2. **Open Google Flow:**
   - Navigate to [Google Flow](https://labs.google/fx/tools/flow) in a new tab.
   - Ensure you are logged in.
3. **Run Automator:**
   - Click on the extension icon in your Chrome toolbar to open the popup.
   - Enter your prompts in the text area (one per line) or upload a `.txt` file.
   - Adjust the **Wait Time** if necessary.
   - Click the **Start** button. The extension will automatically enter the prompts and wait for the generations to finish.
4. **Download Images:**
   - Once all prompts are completed, click the **Download All Generated Images** button in the popup to save them to your computer.

## Note
- The Google Flow tab must be kept open during the generation process.
