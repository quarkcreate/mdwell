import "./styles/base.css";
import "katex/dist/katex.min.css";
import { renderApp } from "./app";
import { renderImePoc } from "./poc/imePoc";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("#app not found");

const params = new URLSearchParams(location.search);
if (params.get("poc") === "ime") {
  renderImePoc(app);
} else {
  renderApp(app);
}
