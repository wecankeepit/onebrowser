/**
 * Question marks on the start page. At first there is one, beside the page's name; it shows and hides one beside each part that has words (`.explains`, fixed text
 * in the page). Those words open under the part's name and move the rest down. Nothing is asked, loaded or remembered.
 */
const control = document.getElementById("explain");
const marks = [...document.querySelectorAll("h2 + .explains")].map((words) => {
  const name = words.previousElementSibling;
  const mark = document.createElement("button");
  mark.type = "button";
  mark.className = "mark";
  mark.textContent = "?";
  mark.hidden = true;
  mark.setAttribute("aria-label", `What “${name.textContent}” is`);
  mark.setAttribute("aria-controls", words.id);
  const open = (yes) => {
    words.hidden = !yes;
    mark.setAttribute("aria-expanded", String(yes));
  };
  open(false);
  mark.addEventListener("click", () => open(words.hidden));
  name.after(mark);
  return { mark, open };
});

control.hidden = false;
control.addEventListener("click", () => {
  const on = control.getAttribute("aria-pressed") !== "true";
  control.setAttribute("aria-pressed", String(on));
  for (const { mark, open } of marks) {
    mark.hidden = !on;
    if (!on) open(false);
  }
});
