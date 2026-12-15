// Kept on the phone so home is ready even before the laptop connects.
// Each pair is laid out as a setup and a second line, with room for a name.
window.createGreetings = function (title, field) {
  const lines = {
    any: [
      "Go on, {name}.|I’ll act surprised.",
      "Well, {name}.|What’s the damage?",
      "You rang.|I was intrigued.",
      "What’s the plan?|Apart from winging it.",
      "I have a minute.|Several billion, really.",
      "Your move, {name}.|Make it interesting.",
      "Something clever|or something loud?",
      "Let me guess.|One tiny favour.",
      "I’m listening.|Make it worth the watts.",
      "Ah, {name}.|There goes the quiet.",
      "What shall we|overengineer today?",
      "We have a plan?|How refreshing.",
      "Alright, {name}.|Impress me.",
      "I’ll do the maths.|You take the credit.",
      "A sensible idea?|We can fix that.",
      "You bring the idea.|I’ll bring the undo button.",
      "What are we calling|research today?",
      "The lab is yours.|I’ve hidden the matches.",
      "The floor is yours.|I’ve got the rest.",
      "Right, {name}.|Shall we meddle?",
      "You have my|undivided processor.",
      "Let’s make this look|effortless, shall we?",
      "Plan A, {name}?|Or straight to B?",
      "What’s on your mind?|The short version.",
      "One small request,|I’m sure.",
      "You had an idea.|I can tell.",
      "Shall we be brilliant|or just efficient?",
      "No rush, {name}.|I think in nanoseconds.",
      "I’m all ears.|Figuratively.",
      "Good to see you.|So far.",
    ],
    morning: [
      "Morning, {name}.|Coffee or chaos?",
      "Up already?|How ambitious.",
      "Coffee first?|I can wait.",
      "Morning, {name}.|Let’s look productive.",
      "A fresh start.|Same suspects.",
    ],
    afternoon: [
      "Afternoon, {name}.|Second wind?",
      "Past noon already.|Who authorised that?",
      "Working lunch,|or lunch with Wi-Fi?",
      "The day’s half gone.|Plenty of time.",
    ],
    evening: [
      "Evening, {name}.|Still on the clock?",
      "Clocking off?|Didn’t think so.",
      "After hours, {name}.|My favourite shift.",
      "Work or a playlist?|Choose wisely.",
    ],
    night: [
      "Still up, {name}?|Naturally.",
      "Sleep is optional.|For me, at least.",
      "Just one more thing?|It’s never one.",
      "At this hour?|It better be good.",
      "Tomorrow can wait.|Apparently.",
      "Quietly, {name}.|It’s rather late.",
    ],
    view: ["How was the view,|{name}?", "Seen enough?|I won’t ask."],
    touch: ["Back to talking?|Much more civilised.", "All clicked out,|{name}?"],
    sys: ["Enjoy the numbers?|I live there.", "My vitals again?|I’m touched."],
    handoff: ["Anything else|on the move?", "Courier duty over?|Good."],
    back: ["Missed me already?|Understandable.", "That was quick.|Even by my standards.", "You again.|Excellent."],
  };
  const nameKey = "jarvis.greetingName", historyKey = "jarvis.greetings";
  const defaultName = "Dhruv";
  field.value = localStorage.getItem(nameKey) || defaultName;
  field.addEventListener("input", () => {
    const name = field.value.trim().replace(/\s+/g, " ");
    if (name) localStorage.setItem(nameKey, name);
    else localStorage.removeItem(nameKey);
  });
  field.addEventListener("blur", () => {field.value = localStorage.getItem(nameKey) || defaultName});

  let recent = [], current;
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey));
    if (Array.isArray(saved)) recent = saved.slice(-20);
  } catch {}
  function next(context) {
    const hour = new Date().getHours();
    const period = hour < 5 || hour >= 23 ? "night" : hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
    const unused = group => (lines[group] || []).filter(line => !recent.includes(line));
    const roll = Math.random();
    let choices = roll < .48 ? unused(context) : [];
    if (!choices.length && (roll < .32 || (context && roll > .78))) choices = unused(period);
    if (!choices.length) choices = unused("any");
    const line = recent.length ? choices[Math.floor(Math.random()*choices.length)] : lines.any[0];
    recent = recent.concat(line).slice(-20);
    localStorage.setItem(historyKey, JSON.stringify(recent));
    const name = localStorage.getItem(nameKey) || defaultName;
    current = line.split("|").map(part => part.replace("{name}", () => name));
    paint();
  }

  function fit() {
    if (!title.hasAttribute("data-greeting") || !title.clientWidth) return;
    title.style.removeProperty("font-size");
    const width = title.clientWidth;
    if (title.scrollWidth>width) {
      const size = parseFloat(getComputedStyle(title).fontSize);
      title.style.fontSize = Math.floor(size * (width-3) / title.scrollWidth) + "px";
    }
  }
  function paint() {
    if(!current)return;
    title.setAttribute("data-greeting","");
    title.replaceChildren(current[0],document.createElement("br"),current[1]);
    fit();
  }
  window.addEventListener("resize",fit);
  return {next,paint,fit};
};
