/** The first half's entry (index.html). */
import { boot } from "./boot.js";
import { view } from "./connect-views.js";
import { mount } from "./draw.js";

mount({ cloud: await boot(), view, side: "connect", other: "./ask.html" });
