// On onebrowser's own page on this computer, and on no other: as the page opens, and when it says that something waits for this Chrome, the worker looks at
// once and not at its next alarm. The page can ask for that look and nothing more, and hears nothing back.
const look = () => void chrome.runtime.sendMessage({ look: true }).catch(() => undefined);
window.addEventListener("onebrowser:look", look);
look();
