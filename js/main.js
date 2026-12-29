document.addEventListener("DOMContentLoaded", function () {
  var toggle = document.querySelector(".nav__toggle");
  var links = document.querySelector(".nav__links");

  if (toggle && links) {
    var setOpen = function (open) {
      document.body.classList.toggle("nav-open", open);
      toggle.setAttribute("aria-expanded", String(open));
    };

    toggle.addEventListener("click", function () {
      setOpen(!document.body.classList.contains("nav-open"));
    });

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || !document.body.classList.contains("nav-open")) return;
      setOpen(false);
      toggle.focus();
    });

    // Rotating or widening past the breakpoint (see style.css) brings the
    // inline menu back — an open overlay must not leave the page locked.
    window.matchMedia("(max-width: 860px)").addEventListener("change", function () {
      setOpen(false);
    });

    links.querySelectorAll("a").forEach(function (link) {
      link.addEventListener("click", function () {
        setOpen(false);
      });
    });
  }

  // The nav/footer normally use mix-blend-mode: difference to stay legible
  // over any slide. Over the hero video that reads as a muddy near-black, so
  // there we want the nav to just be plain pink — toggle a body class while
  // the home slide fills most of the viewport.
  var hero = document.querySelector(".slide-home");
  if (hero && "IntersectionObserver" in window) {
    new IntersectionObserver(
      function (entries) {
        document.body.classList.toggle("over-hero", entries[0].isIntersecting);
      },
      { threshold: 0.5 }
    ).observe(hero);
  }
});
