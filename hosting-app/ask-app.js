/** The second half's entry (ask.html). Nothing that is added to the first half is loaded here (test/hosting-app.test.ts). */
import { view } from "./ask-views.js";
import { boot } from "./boot.js";
import { mount } from "./draw.js";

mount({ cloud: await boot({ signsIn: false }), view, side: "ask", other: "./" });
