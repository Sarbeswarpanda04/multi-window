const form = document.querySelector("#launcher-form");
const urlInput = document.querySelector("#url-input");
const urlError = document.querySelector("#url-error");
const status = document.querySelector("#status");
const launchButton = document.querySelector("#launch-button");
const windowsSection = document.querySelector("#windows-section");
const windowsGrid = document.querySelector("#windows-grid");
const windowsTitle = document.querySelector("#windows-title");
const clearButton = document.querySelector("#clear-button");
const widthRange = document.querySelector("#width-range");
const heightRange = document.querySelector("#height-range");
const widthValue = document.querySelector("#width-value");
const heightValue = document.querySelector("#height-value");

function normalizeUrl(value) {
  const trimmed = value.trim();

  if (!trimmed) {
    throw new Error("Enter a URL to launch.");
  }

  let url;

  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid URL, including http:// or https://.");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Only HTTP and HTTPS URLs can be opened.");
  }

  return url.href;
}

function getEmbedUrl(url) {
  const parsed = new URL(url);

  if (parsed.hostname === "youtu.be") {
    const videoId = parsed.pathname.slice(1);
    return videoId
      ? `https://www.youtube-nocookie.com/embed/${videoId}?enablejsapi=1&origin=${encodeURIComponent(location.origin)}`
      : url;
  }

  if (
    parsed.hostname === "www.youtube.com" ||
    parsed.hostname === "youtube.com" ||
    parsed.hostname === "m.youtube.com"
  ) {
    const videoId = parsed.searchParams.get("v");
    return videoId
      ? `https://www.youtube-nocookie.com/embed/${videoId}?enablejsapi=1&origin=${encodeURIComponent(location.origin)}`
      : url;
  }

  return url;
}

function updateRangeValue(range, output) {
  output.textContent = `${range.value} px`;
}

function generateWindows(url, count, width, height) {
  const fragment = document.createDocumentFragment();
  const embedUrl = getEmbedUrl(url);
  const isYouTube = embedUrl.startsWith(
    "https://www.youtube-nocookie.com/embed/",
  );
  const frameUrl = isYouTube
    ? embedUrl
    : `/proxy?url=${encodeURIComponent(embedUrl)}`;

  for (let index = 0; index < count; index += 1) {
    const card = document.createElement("article");
    card.className = "window-card";
    card.style.setProperty("--window-width", `${width}px`);
    card.style.setProperty("--window-height", `${height}px`);

    const bar = document.createElement("div");
    bar.className = "window-bar";
    bar.innerHTML =
      '<span class="window-dot"></span>' +
      '<span class="window-dot"></span>' +
      '<span class="window-dot"></span>';

    const number = document.createElement("span");
    number.className = "window-number";
    number.textContent = `Window ${index + 1}`;
    bar.append(number);

    const iframe = document.createElement("iframe");
    iframe.className = "window-frame";
    iframe.src = frameUrl;
    iframe.title = `Window ${index + 1}: ${url}`;
    iframe.loading = "lazy";
    iframe.referrerPolicy = isYouTube
      ? "unsafe-url"
      : "strict-origin-when-cross-origin";
    iframe.allow =
      "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
    iframe.allowFullscreen = true;

    card.append(bar, iframe);
    fragment.append(card);
  }

  windowsGrid.replaceChildren(fragment);
  windowsSection.hidden = false;
  windowsTitle.textContent = `${count} generated windows`;
  windowsSection.scrollIntoView({ behavior: "smooth", block: "start" });
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  urlError.textContent = "";
  urlInput.classList.remove("invalid");
  status.textContent = "";

  let url;

  try {
    url = normalizeUrl(urlInput.value);
  } catch (error) {
    urlError.textContent = error.message;
    urlInput.classList.add("invalid");
    urlInput.focus();
    return;
  }

  const count = Number(
    new FormData(form).get("count"),
  );

  const width = Number(widthRange.value);
  const height = Number(heightRange.value);

  generateWindows(url, count, width, height);
  status.textContent = `Generated ${count} windows inside this page.`;
});

clearButton.addEventListener("click", () => {
  windowsGrid.replaceChildren();
  windowsSection.hidden = true;
  status.textContent = "Cleared all generated windows.";
  urlInput.focus();
});

widthRange.addEventListener("input", () => {
  updateRangeValue(widthRange, widthValue);
});

heightRange.addEventListener("input", () => {
  updateRangeValue(heightRange, heightValue);
});
