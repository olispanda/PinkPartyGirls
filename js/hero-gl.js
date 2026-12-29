/* ==========================================================================
   Hero — WebGL scene with the bubble inside it.

   The CSS route hit a wall: a refracting bubble built out of backdrop-filter
   and an SVG displacement map looks different in every engine. Chromium runs
   it, WebKit refuses the painted map and needs a cloned copy of the page,
   Firefox runs neither. Three code paths, three results, and the one thing
   asked for — the same bubble everywhere — out of reach.

   So the hero stops being HTML that something filters, and becomes a scene
   that draws itself: the video, the wash and the wordmark are textures, and
   the bubble is maths in a fragment shader. WebGL behaves the same in every
   browser, which is the whole point.

   This is only possible because the hero holds no text. The wordmark is a
   flat SVG, so nothing here costs us real copy, selectable text or anything
   a search engine reads — those all live in the sections below, untouched.

   The DOM stays exactly as it was and is merely made invisible: it is the
   fallback when WebGL is missing, it still provides the alt text, and its
   geometry is what tells the shader where to put the wordmark.
   ========================================================================== */
(function () {
  "use strict";

  var VERT =
    "attribute vec2 aPos;varying vec2 vUv;void main(){vUv=aPos*0.5+0.5;gl_Position=vec4(aPos,0.0,1.0);}";

  /* The outline. It wobbles all the time, slowly and organically, the way a
     floating soap bubble does — even at rest — rather than stretching along
     the direction of travel.

     Standing waves, the way a real bubble's surface rings: an oval that swaps
     between lying and standing, with a softer three- and four-lobed shiver
     on top, each at its own tempo so the sum never visibly repeats. The axes
     drift slowly as well, so it is never quite the same oval twice. Shared by
     both canvases so their edges agree. a is the angle round the centre, t
     the time in seconds; the result scales the radius. */
  var WOBBLE = [
    "float wobble(float a,float t){",
    " return 0.040*cos(2.0*(a-0.07*t))*sin(1.3*t)",
    "  +0.022*cos(3.0*(a+0.05*t)+1.1)*sin(1.9*t+1.3)",
    "  +0.012*cos(4.0*(a-0.04*t)+2.3)*sin(2.6*t+0.4);}"
  ].join("\n");

  /* The soap film's colour, shared by both canvases: the main one adds it as
     a faint sheen of light, the film canvas tints its overlay with it.

     Thin-film interference: light off the film's front and back surfaces
     interferes, and which wavelengths survive depends on the thickness (in
     nanometres) and the angle inside the film. The film is thinner at the
     top, where it drains, and stirred by slow swirls. n is the surface
     normal, t the time; the result runs 0..2 per channel and averages 1. */
  var FILMPATTERN = [
    "float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,4.1414)))*43758.5453);}",
    "float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);",
    " return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),f.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),f.x),f.y);}",
    "vec3 filmColour(vec3 n,float t){",
    " float th=mix(300.0,620.0,0.5+0.5*n.y)",
    "  +240.0*(noise(n.xy*1.3+vec2(t*0.05,-t*0.035))-0.5)",
    "  +120.0*(noise(n.xy*2.7-t*0.06)-0.5);",
    " float sinT=sqrt(1.0-n.z*n.z)/1.33;", // 1.33: soapy water
    " return 1.0-cos(12.566*1.33*th*sqrt(1.0-sinT*sinT)/vec3(650.0,532.0,450.0));}"
  ].join("\n");

  var FRAG = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uVideo;",
    "uniform sampler2D uLogo;",
    "uniform float uLogoOwn;", // 1: draw the logo in its own colours
    "uniform sampler2D uPage;",
    "uniform vec2 uRes;",
    "uniform vec2 uVideoRes;",
    "uniform vec4 uLogoRect;",
    "uniform vec4 uHeroRect;",
    "uniform vec2 uPageSize;",
    "uniform float uScroll;",
    "uniform float uHasPage;",
    "uniform vec2 uBubble;",
    "uniform float uRadius;",
    "uniform float uAlpha;",
    "uniform float uTime;",
    "uniform vec3 uAccent;",
    "uniform float uHasVideo;",
    WOBBLE,
    FILMPATTERN,

    /* A soap bubble as the reference shows it, read off its screenshots.

       Through the middle the page shows as it is — the film is too thin to
       bend anything. The refraction lives in a narrow band at the rim,
       where the eye looks through the wall edge-on and so through a long
       run of it: there the band shows what lies around the bubble, squeezed
       in towards the edge, so letters just outside reappear inside as thin
       arcs hugging the rim, with a fine rainbow where the colours part.

       The milky, iridescent body is not drawn here at all. It lightens
       whatever is behind in proportion to how light that is — milky over
       pink, barely there over black — and that is a blend mode, not
       something this canvas can do to a page it cannot see. It lives in a
       second canvas blended with overlay (FILM, below); only a faint
       coloured sheen is added here. */
    "const float MAG = 1.0;",   // how much the middle enlarges; 1 = not at
                                // all, as in the reference
    "const float BAND = 0.20;", // width of the rim band, in radii
    "const float BEND = 0.14;", // how far beyond the edge the rim reaches, in
                                // radii: everything out to there is squeezed
                                // into the band
    "const float CA = 0.14;",   // how much further blue reaches than red,
                                // in the band
    "const int SAMPLES = 3;",   // rays per colour band
    "const float SHEEN = 0.006;",    // film colour over the middle, as added light
    "const float SHEEN_RIM = 0.025;", // … and extra towards the rim

    /* object-fit: cover, in shader form */
    "vec2 coverUV(vec2 frag,vec2 res,vec2 tex){",
    " float rs=res.x/res.y,rt=tex.x/tex.y;vec2 s=vec2(1.0);",
    " if(rs>rt){s.y=rt/rs;}else{s.x=rs/rt;}",
    " return (frag/res-0.5)*s+0.5;}",

    /* How pink a pixel already is, 0..1 — the video keeps its own colour
       only where this is high, and fades to the greyscale look everywhere
       else (see its one use, in scene() below). Hue first: the standard
       six-wedge formula off max/min/mid channel, compared as a circular
       distance to the brand's pink (340°) so it wraps past 360 correctly.
       Gated by saturation too, so a grey or near-black pixel — hue is
       meaningless once there is almost no colour left to have a hue —
       never gets nudged back towards colour by hue noise. */
    "float pinkAmount(vec3 c){",
    " float mx=max(c.r,max(c.g,c.b)),mn=min(c.r,min(c.g,c.b)),d=mx-mn;",
    " if(d<0.0005||mx<0.02) return 0.0;",
    " float h;",
    " if(mx==c.r) h=mod((c.g-c.b)/d,6.0);",
    " else if(mx==c.g) h=(c.b-c.r)/d+2.0;",
    " else h=(c.r-c.g)/d+4.0;",
    " h*=60.0; if(h<0.0) h+=360.0;",
    " float hd=abs(h-340.0); hd=min(hd,360.0-hd);",
    " float hueM=1.0-smoothstep(22.0,55.0,hd);",
    " float satM=smoothstep(0.22,0.42,d/mx);",
    " return hueM*satM;}",

    /* The hero as it looks without the bubble: greyscale video, the pink
       wash from the top right, then the wordmark.

       The canvas now covers the whole page rather than just the hero, so
       the bubble can travel down through the other sections. Outside the
       hero rectangle this returns nothing at all — alpha zero — and the
       page below shows through untouched. */
    /* Text drawn from the page, in document space — the bubble bends this
       the same way it bends the hero. */
    "vec4 pageText(vec2 frag){",
    " if(uHasPage<0.5) return vec4(0.0);",
    " vec2 uv=vec2(frag.x/uPageSize.x,(frag.y+uScroll)/uPageSize.y);",
    " if(uv.x<0.0||uv.x>1.0||uv.y<0.0||uv.y>1.0) return vec4(0.0);",
    " return texture2D(uPage,uv);}",

    "vec4 scene(vec2 frag){",
    " vec4 txt=pageText(frag);",
    " vec2 h=frag-uHeroRect.xy;",
    " if(h.x<0.0||h.y<0.0||h.x>uHeroRect.z||h.y>uHeroRect.w) return txt;",
    " vec3 col=vec3(0.035,0.031,0.035);",
    " if(uHasVideo>0.5){",
    "  vec2 vuv=coverUV(h,uHeroRect.zw,uVideoRes);",
    "  vec3 v=texture2D(uVideo,vuv).rgb;",
    "  float g=dot(v,vec3(0.299,0.587,0.114));",
    "  g=clamp((g-0.5)*1.05+0.5,0.0,1.0);",
    /* Only the already-pink pixels keep their colour (stage lights, a pink
       shirt, the accent on a poster) — everything else is the greyscale
       above, exactly as before. */
    "  col=mix(vec3(g),v,pinkAmount(v));}",
    " col=mix(col,vec3(0.035,0.031,0.035),0.45);",
    " float d=distance(h,vec2(uHeroRect.z,0.0))/(uHeroRect.z*1.05);",
    /* The corner wash stays monochrome — luma of the accent rather than the
       accent itself — so the hero background is always black & white, even
       when the pink-egg picker changes --accent. Only the wordmark below
       keeps the real colour: that's the logo, not the photographic image. */
    " float washG=dot(uAccent,vec3(0.299,0.587,0.114));",
    " col=mix(col,vec3(washG),0.55*(1.0-smoothstep(0.0,1.0,d)));",
    " vec2 luv=(frag-uLogoRect.xy)/uLogoRect.zw;",
    " if(luv.x>=0.0&&luv.x<=1.0&&luv.y>=0.0&&luv.y<=1.0){",
    "  vec4 lg=texture2D(uLogo,luv);",
    "  col=mix(col,mix(uAccent,lg.rgb,uLogoOwn),lg.a);}",
    " col=mix(col,txt.rgb,txt.a);",
    " return vec4(col,1.0);}",

    /* One look-up at spectral position t, -1 red to +1 blue: the page
       sampled base + rim radii further out along dir, with the rim part a
       touch longer for blue than for red, which is the fringe. */
    "vec4 bend(vec2 frag,vec2 dir,float base,float rim,float t){",
    " return scene(frag+dir*(base+rim*(1.0+CA*t))*uRadius);}",

    "void main(){",
    " vec2 frag=vec2(vUv.x,1.0-vUv.y)*uRes;",
    " vec2 rel=frag-uBubble;",
    /* position in radii of the wobbling outline (see WOBBLE) */
    " vec2 d=rel/(uRadius*(1.0+wobble(atan(rel.y,rel.x+1e-6),uTime)));",
    " float r=length(d);",
    " if(r>=1.0||uAlpha<=0.004){vec4 p=scene(frag);gl_FragColor=vec4(p.rgb*p.a,p.a);return;}",
    /* the sphere: analytic normal of a hemisphere */
    " vec3 n=vec3(d,sqrt(max(0.0,1.0-dot(d,d))));",
    /* Where each pixel looks, as a radius: r/MAG through the middle — just
       r at MAG 1 — plus a term rising with the square across the rim
       band, so the very edge looks BEND beyond itself. Everything from just
       inside the band out to that far beyond the bubble is squeezed into
       the band, harder towards the edge: letters crossing it curl into thin
       arcs that hug the rim, a stroke just inside the left rim comes out as
       "(", and letters just outside show up a second time inside the edge —
       all as in the reference. (Pulling inwards, tried before, gave ")" and
       hid those letters instead.) The radius looked at only ever grows with
       r, so nothing folds back on itself, whatever the numbers. */
    " float u=max(0.0,r-(1.0-BAND))/BAND;",
    " float base=r*(1.0/MAG-1.0);",
    " float rim=(1.0+BEND-1.0/MAG)*u*u;",
    " vec2 dir=rel/max(length(rel),1e-4);",
    /* A spectrum rather than three copies: each colour band is swept by a
       few rays at neighbouring indices, so the fringe is a smooth rainbow.
       Summed premultiplied — over the sections the scene is transparent
       except for the text, and averaging straight colour there would drag
       every anti-aliased edge towards black. */
    " vec3 prem=vec3(0.0),cov=vec3(0.0);",
    " for(int i=0;i<SAMPLES;i++){",
    "  float s=(float(i)+0.5)/float(SAMPLES)*0.6667;",
    "  vec4 cr=bend(frag,dir,base,rim,-1.0+s);",
    "  vec4 cg=bend(frag,dir,base,rim,-0.3333+s);",
    "  vec4 cb=bend(frag,dir,base,rim,0.3333+s);",
    "  prem+=vec3(cr.r*cr.a,cg.g*cg.a,cb.b*cb.a);",
    "  cov+=vec3(cr.a,cg.a,cb.a);}",
    " prem/=float(SAMPLES);",
    " float a=dot(cov,vec3(1.0/(3.0*float(SAMPLES))));",
    /* The film catches a little light of its own, coloured by interference:
       the oily sheen that shows even over black, where the overlay has
       nothing to lighten. Faint across the middle, stronger towards the rim
       where the wall is seen edge-on, plus a hairline right at the edge.
       Added, so it lightens whatever is behind. */
    " vec3 sheen=filmColour(n,uTime)*0.5;",
    " prem+=sheen*(SHEEN+SHEEN_RIM*pow(1.0-n.z,2.0))+vec3(0.10)*pow(1.0-n.z,6.0);",
    /* a pixel and a half of feathering at the silhouette, whatever the size */
    " float edge=1.0-smoothstep(1.0-1.5/uRadius,1.0,r);",
    " vec4 plain=scene(frag);",
    " float k=uAlpha*edge;",
    /* premultiplied: the canvas composites over the page below */
    " gl_FragColor=mix(vec4(plain.rgb*plain.a,plain.a),vec4(prem,a),k);}"
  ].join("\n");

  /* The film: the bubble's body, drawn into a small canvas of its own that
     the browser blends onto the page with mix-blend-mode: overlay.

     Overlay is the point. A value of one half leaves the page as it is;
     above that it scales dark tones up in proportion — black stays black,
     the dark hero brightens only a touch — and turns pale ones milky, which
     is what the reference bubble does over a light background. (Soft light,
     tried first, lifts dark mid-tones most of all, and those are exactly
     what the hero video is made of: it laid a grey veil over the bubble and
     made it read as a magnifying glass.) Per channel, so where the film
     favours a colour it tints the page towards it. The browser does this
     against the real page pixels, sections included — the one thing the
     main canvas cannot, since it never sees the page behind it. */
  var FILM = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform vec2 uRes;",
    "uniform float uRadius;",
    "uniform float uAlpha;",
    "uniform float uTime;",
    WOBBLE,
    FILMPATTERN,

    "const float MILK = 0.3;",  // how milky the body is, 0 … 1
    "const float IRI = 0.04;",  // how strongly the film colours it. Overlay
                                // scales each channel on its own, so a little
                                // goes a long way: at 0.6 it was an acid-trip
                                // rainbow disc

    "void main(){",
    " vec2 rel=(vec2(vUv.x,1.0-vUv.y)-0.5)*uRes;",
    /* the same outline as the main canvas, so the two edges agree */
    " vec2 d=rel/(uRadius*(1.0+wobble(atan(rel.y,rel.x+1e-6),uTime)));",
    " float r=length(d);",
    " if(r>=1.0||uAlpha<=0.004){gl_FragColor=vec4(0.0);return;}",
    " vec3 n=vec3(d,sqrt(max(0.0,1.0-dot(d,d))));",
    " vec3 tint=mix(vec3(1.0),filmColour(n,uTime),IRI);",
    /* milkier towards the rim, where the wall is seen edge-on */
    " float lift=mix(MILK,1.0,pow(1.0-n.z,2.0));",
    " vec3 s=0.5+0.2*clamp(tint*lift,0.0,1.0);",
    " float k=uAlpha*(1.0-smoothstep(1.0-1.5/uRadius,1.0,r));",
    " gl_FragColor=vec4(s*k,k);}"
  ].join("\n");

  function compile(gl, type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      if (window.console) console.warn("hero-gl:", gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }

  // Compile and link against the shared vertex shader, and set up the one
  // oversized triangle that covers the canvas.
  function program(gl, frag) {
    var vs = compile(gl, gl.VERTEX_SHADER, VERT);
    var fs = compile(gl, gl.FRAGMENT_SHADER, frag);
    if (!vs || !fs) return null;
    var p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      if (window.console) console.warn("hero-gl:", gl.getProgramInfoLog(p));
      return null;
    }
    gl.useProgram(p);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var aPos = gl.getAttribLocation(p, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    return p;
  }

  function init() {
    var hero = document.querySelector(".slide-home");
    if (!hero) return;
    var video = hero.querySelector(".slide-home__video");
    var logoImg = hero.querySelector(".slide-home__logo");
    if (!logoImg) return;

    var reduceMotion =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) return;

    /* The autoplay attribute alone is not enough: Safari may leave the video
       paused. Ask again once it has data (also after js/cms.js swaps the
       file), when the tab comes back, and on the first touch or click, which
       is what iOS insists on in Low Power Mode. */
    if (video) {
      var keepPlaying = function () {
        if (!video.paused || document.hidden) return;
        var p = video.play();
        if (p && p.catch) p.catch(function () { /* refused; the next event retries */ });
      };
      video.addEventListener("loadeddata", keepPlaying);
      document.addEventListener("visibilitychange", keepPlaying);
      window.addEventListener("pageshow", keepPlaying);
      document.addEventListener("touchend", keepPlaying, { passive: true });
      document.addEventListener("click", keepPlaying);
      keepPlaying();
    }

    var canvas = document.createElement("canvas");
    canvas.className = "hero-gl";
    canvas.setAttribute("aria-hidden", "true");
    /* Transparent, because it spans the whole viewport: the hero is drawn
       into it, everything below shows through it, and the bubble travels
       across both. */
    var gl =
      canvas.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true }) ||
      canvas.getContext("experimental-webgl", { alpha: true, antialias: false });
    if (!gl) return; // no WebGL — the DOM hero stays exactly as it is

    var prog = program(gl, FRAG);
    if (!prog) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied

    var U = {};
    [
      "uVideo", "uLogo", "uLogoOwn", "uRes", "uVideoRes", "uLogoRect", "uHeroRect", "uPage", "uPageSize", "uScroll", "uHasPage", "uBubble",
      "uRadius", "uAlpha", "uTime", "uAccent", "uHasVideo"
    ].forEach(function (n) {
      U[n] = gl.getUniformLocation(prog, n);
    });

    function makeTex(unit) {
      var t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array([0, 0, 0, 0]));
      return t;
    }
    var videoTex = makeTex(0);
    var logoTex = makeTex(1);
    gl.uniform1i(U.uVideo, 0);
    gl.uniform1i(U.uLogo, 1);

    /* The wordmark is drawn into a canvas at its on-screen size rather than
       handed over as an SVG: only its alpha is used, the colour comes from
       --accent in the shader, so the hue picker keeps working.

       Except when the logo has several colours of its own (black letters
       with a pink edge, or a file with a solid background): the tint would
       flatten it into a single pink shape. Those keep their own colours. */
    function isMulticolour(cx, w, h) {
      try {
        var px = cx.getImageData(0, 0, w, h).data;
        var first = -1;
        for (var i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 250) continue; // soft edges say nothing reliable
          if (first < 0) first = i;
          else if (
            Math.abs(px[i] - px[first]) > 40 ||
            Math.abs(px[i + 1] - px[first + 1]) > 40 ||
            Math.abs(px[i + 2] - px[first + 2]) > 40
          ) return true;
        }
        return false;
      } catch (e) {
        return false;
      }
    }
    var logoReady = false;
    function loadLogo() {
      var img = new Image();
      img.onload = function () {
        var r = logoImg.getBoundingClientRect();
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var w = Math.max(2, Math.round((r.width || 320) * dpr));
        var h = Math.max(2, Math.round((r.height || 320) * dpr));
        var c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        var cx = c.getContext("2d");
        cx.drawImage(img, 0, 0, w, h);
        gl.uniform1f(U.uLogoOwn, isMulticolour(cx, w, h) ? 1 : 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, logoTex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
        logoReady = true;
      };
      img.src = logoImg.currentSrc || logoImg.src;
    }
    loadLogo();
    // js/cms.js may swap the logo after this has run; pick up the new file.
    logoImg.addEventListener("load", loadLogo);

    document.body.appendChild(canvas);

    /* The film canvas (see FILM). Sized to the bubble rather than the
       viewport and moved with a transform, so the browser only has to blend
       the patch the bubble covers. Optional: without it the bubble still
       refracts, it just has no body. */
    var film = document.createElement("canvas");
    film.className = "hero-gl-film";
    film.setAttribute("aria-hidden", "true");
    var fgl = film.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true });
    var fprog = fgl && program(fgl, FILM);
    var FU = {};
    var filmPx = 0;
    if (fprog) {
      ["uRes", "uRadius", "uAlpha", "uTime"].forEach(function (n) {
        FU[n] = fgl.getUniformLocation(fprog, n);
      });
      document.body.appendChild(film);
    } else {
      film = null;
    }

    /* The DOM hero is not hidden yet. It is the fallback, and hiding it before
       anything has been drawn is how a failure here turns into a black hole
       where the hero used to be — which is exactly what happened the first
       time. The class goes on after the first successful frame, and if none
       arrives the canvas removes itself. */
    var painted = false;
    setTimeout(function () {
      if (painted) return;
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      if (film && film.parentNode) film.parentNode.removeChild(film);
    }, 4000);

    /* ---- page text as a texture ------------------------------------------
       The shader can only bend what it has as pixels. The hero was easy —
       video and a flat SVG are already images — but the sections below are
       HTML, and that is the whole reason the bubble stopped refracting once
       it left the hero.

       The reference site sidesteps this by not having HTML text at all: its
       copy lives in a JSON blob, complete with its own line-break markers,
       and is drawn into a canvas with fillText. Same idea here, with one
       improvement: rather than re-implementing line breaking, the browser's
       own line boxes are read back per character, so the drawn text lands
       exactly where the HTML would have, with the same breaks.

       The elements stay in the DOM and only lose visibility. They remain the
       accessible copy, they remain what a crawler reads, and they are what
       these measurements come from. */
    var TEXT_SEL = [
      ".slide-statement__heading",
      ".slide-events__heading",
      ".slide-events__list"
    ].join(",");

    /* Controls are the one thing that must NOT go through the texture, and
       they are excluded wherever they appear — as a block of their own, or
       sitting inside one of the blocks above. .pink-word is the easter-egg
       chip from js/pink-egg.js: prose to look at, but a real button (it
       carries role="button" and opens the hue picker).

       A glyph survives the rim: bent, it is still a letter. A pill outline
       does not. It is a single hairline stroke running a couple of hundred
       pixels, and the rim band squeezes everything from just inside itself
       out to BEND radii beyond the bubble into that strip — so the stroke
       arrives as a curved arc plus a second, ghosted copy of itself, which
       reads as a broken button rather than as glass. The wobble keeps it
       moving, so it never settles into something the eye forgives.

       The redraw below is also lossy in a way prose never notices, and a
       control does. It knows about background-color and borders, so it
       misses the chip's ring (a box-shadow) and its rotate(-1deg) — and
       because the box it paints comes from getClientRects, which on a
       rotated element is the enclosing upright rectangle, it lands a couple
       of pixels PROUD of the real chip. The canvas sits above the page, so
       that oversized slab covers the very ring it failed to draw.

       Left as real HTML they keep all of it: ring, tilt, hover, focus ring
       and the ::after arrow (a pseudo-element, which the character walk
       below could never have picked up anyway). The bubble still passes
       over them — the canvas is transparent where it draws nothing, and the
       film overlay tints them as it goes by. Only the bending is gone. */
    var CTRL_SEL = ".btn,.btn-dark-outline,.pink-word";
    function isControl(node) {
      return !!(node && node.closest && node.closest(CTRL_SEL));
    }
    var pageTex = makeTex(2);
    gl.uniform1i(U.uPage, 2);
    var pageH = 1, pageReady = false;

    // Split an element into rendered lines: walk its characters, and start a
    // new line whenever the browser puts one on a different row.
    function linesOf(el) {
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      var range = document.createRange();
      var lines = [];
      var node, cur = null, curOwner = null;
      while ((node = walker.nextNode())) {
        var text = node.nodeValue;
        // Colour and case follow the text's own parent, not the block: the
        // "pink" chip sits inside the heading with its own styling.
        var owner = node.parentElement || el;
        if (isControl(owner)) continue; // controls stay real HTML — see CTRL_SEL
        if (owner !== curOwner) {
          curOwner = owner;
          cur = null; // never merge two elements' text into one run
        }
        for (var i = 0; i < text.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          var r = range.getBoundingClientRect();
          if (!r.width && !r.height) {
            if (cur) cur.text += text[i]; // spaces at a wrap have no box
            continue;
          }
          if (!cur || Math.abs(r.top - cur.top) > 2) {
            cur = { top: r.top, bottom: r.bottom, left: r.left, text: text[i], owner: owner };
            lines.push(cur);
          } else {
            cur.text += text[i];
            if (r.bottom > cur.bottom) cur.bottom = r.bottom;
          }
        }
      }
      return lines;
    }

    // Anything inside the block that paints its own box — the chip's marker
    // highlight, for one — has to come along, or the text arrives naked.
    function paintBoxes(cx, el, sy) {
      // The element itself comes along: a block can carry its own fill or
      // border, and looking only at its children would lose it. Controls drop
      // out here for the reason given at CTRL_SEL — their outline is what the
      // rim mangles, so they never enter the texture.
      var kids = [el].concat(Array.prototype.slice.call(el.querySelectorAll("*")))
        .filter(function (k) { return !isControl(k); });
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        var ks = getComputedStyle(k);
        var bg = ks.backgroundColor;
        if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") continue;
        var rad = parseFloat(ks.borderRadius) || 0;
        cx.fillStyle = bg;
        /* Per line fragment, not one enclosing rectangle. An inline element
           that wraps has a box per line, and the union of them is a slab
           that covers the gap between — which is what drew the oversized
           panel and the stray block after it. */
        var rects = k.getClientRects();
        for (var q = 0; q < rects.length; q++) {
          var b = rects[q];
          if (!b.width || !b.height) continue;
          if (rad > 0 && cx.roundRect) {
            cx.beginPath();
            cx.roundRect(b.left, b.top + sy, b.width, b.height, Math.min(rad, b.height / 2));
            cx.fill();
          } else {
            cx.fillRect(b.left, b.top + sy, b.width, b.height);
          }
        }
      }
      // Outlines separately: the buttons here are borders with no fill, and
      // without this they arrive as labels floating in mid-air.
      for (i = 0; i < kids.length; i++) {
        var e2 = kids[i];
        var s2 = getComputedStyle(e2);
        var bw = parseFloat(s2.borderTopWidth) || 0;
        if (s2.borderTopStyle === "none") bw = 0;
        var bb2 = s2.borderBottomStyle === "none" ? 0 : parseFloat(s2.borderBottomWidth) || 0;
        // Rules rather than boxes: the show list has a line on top, its rows
        // one underneath, and neither has sides.
        if ((bw || bb2) && !(parseFloat(s2.borderLeftWidth) || 0)) {
          var rr = e2.getBoundingClientRect();
          if (bw) {
            cx.fillStyle = s2.borderTopColor;
            cx.fillRect(rr.left, rr.top + sy, rr.width, bw);
          }
          if (bb2) {
            cx.fillStyle = s2.borderBottomColor;
            cx.fillRect(rr.left, rr.bottom + sy - bb2, rr.width, bb2);
          }
          continue;
        }
        if (!bw) continue;
        var br = parseFloat(s2.borderRadius) || 0;
        cx.strokeStyle = s2.borderTopColor;
        cx.lineWidth = bw;
        var brects = e2.getClientRects();
        for (var z = 0; z < brects.length; z++) {
          var bb = brects[z];
          if (!bb.width || !bb.height) continue;
          if (br > 0 && cx.roundRect) {
            cx.beginPath();
            cx.roundRect(bb.left + bw / 2, bb.top + sy + bw / 2, bb.width - bw, bb.height - bw,
              Math.min(br, (bb.height - bw) / 2));
            cx.stroke();
          } else {
            cx.strokeRect(bb.left + bw / 2, bb.top + sy + bw / 2, bb.width - bw, bb.height - bw);
          }
        }
      }
    }

    var textRetry = 0;

    function buildTextLayer() {
      var els = document.querySelectorAll(TEXT_SEL);
      if (!els.length) return;
      /* Never measure mid-animation. These blocks fade and slide in on
         scroll, and a box measured halfway through lands at a position the
         element has already left — which is how a chip ends up drawn as an
         oversized panel sitting beside its own text. Wait it out and retry. */
      if (document.getAnimations) {
        for (var q = 0; q < els.length; q++) {
          var running = els[q].getAnimations
            ? els[q].getAnimations({ subtree: true })
            : [];
          if (running.length) {
            clearTimeout(textRetry);
            textRetry = setTimeout(buildTextLayer, 240);
            return;
          }
        }
      }
      /* Un-mark first: the class makes these transparent, and on a rebuild we
         would otherwise measure that transparency and draw nothing. Restored
         at the end of the same task, so nothing is ever painted uncovered. */
      for (var u = 0; u < els.length; u++) {
        els[u].classList.add("is-gl-measuring");
        els[u].classList.remove("is-gl-text");
      }
      var docH = Math.max(
        document.documentElement.scrollHeight,
        document.body ? document.body.scrollHeight : 0
      );
      // Cap the texture: tall pages would otherwise blow past the limit, and
      // this only has to cover what the bubble can reach.
      var scale = Math.min(DPR, 1.5);
      var texW = Math.min(4096, Math.round(W * scale));
      var texH = Math.min(8192, Math.round(docH * scale));
      var c = document.createElement("canvas");
      c.width = texW;
      c.height = texH;
      var cx = c.getContext("2d");
      if (!cx) return;
      cx.scale(texW / W, texH / docH);
      cx.textBaseline = "alphabetic";

      var sy = window.scrollY || window.pageYOffset || 0;
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        var cs = getComputedStyle(el);
        // Measured while visible; hidden elements still have boxes, so this
        // keeps working on every rebuild.
        var lines = linesOf(el);
        paintBoxes(cx, el.parentNode === document.body ? el : el, sy);
        for (var j = 0; j < lines.length; j++) {
          var ln = lines[j];
          var os = getComputedStyle(ln.owner);
          cx.fillStyle = os.color;
          cx.font = os.fontStyle + " " + os.fontWeight + " " + os.fontSize + " " + os.fontFamily;
          var tt = os.textTransform;
          var t = ln.text;
          if (tt === "uppercase") t = t.toUpperCase();
          else if (tt === "lowercase") t = t.toLowerCase();
          // Baseline from the line box: its bottom minus the descender, which
          // is close enough that the drawn line sits on the HTML one.
          var fsize = parseFloat(os.fontSize) || 16;
          var base = ln.bottom - (ln.bottom - ln.top - fsize) / 2 - fsize * 0.21;
          cx.fillText(t, ln.left, base + sy);
        }
        el.classList.add("is-gl-text");
      }
      for (var v = 0; v < els.length; v++) els[v].classList.remove("is-gl-measuring");

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, pageTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      pageH = docH;
      pageReady = true;
    }

    /* ---- state ---- */
    var W = 0, H = 0, DPR = 1;
    function resize() {
      DPR = Math.min(window.devicePixelRatio || 1, 2);
      W = Math.max(1, Math.round(window.innerWidth));
      H = Math.max(1, Math.round(window.innerHeight));
      canvas.width = Math.round(W * DPR);
      canvas.height = Math.round(H * DPR);
      canvas.style.width = W + "px";
      canvas.style.height = H + "px";
      gl.viewport(0, 0, canvas.width, canvas.height);
    }
    resize();
    /* Phones fire resize whenever the address bar slides in or out, i.e. in
       the middle of scrolling. Nothing reflows then, so the costly parts (the
       wordmark and the text layer) are only redone if the layout did change. */
    window.addEventListener("resize", function () {
      var oldW = W, oldDPR = DPR;
      resize();
      if (W !== oldW || DPR !== oldDPR || document.documentElement.scrollHeight !== pageH) {
        loadLogo();
        buildTextLayer();
      }
    }, { passive: true });
    // Fonts change the line boxes, so wait for them before measuring.
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { buildTextLayer(); });
    } else {
      setTimeout(buildTextLayer, 400);
    }
    // The CMS fills content in late; remeasure once it settles.
    setTimeout(buildTextLayer, 1500);
    // Blocks reveal as they scroll into view, each with its own animation —
    // remeasure whenever one lands.
    document.addEventListener(
      "animationend",
      function (e) {
        if (e.target && e.target.closest && e.target.closest(TEXT_SEL)) {
          clearTimeout(textRetry);
          textRetry = setTimeout(buildTextLayer, 60);
        }
      },
      true
    );

    var finePointer = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
    /* Sized to the viewport, not fixed: a glass ball only reads as one when
       it is big enough to bend a few letters at once. Smaller than that and
       the rim — where all the effect lives — is a handful of pixels. */
    function bubbleSize() {
      var m = Math.min(W, H);
      return finePointer
        ? Math.max(180, Math.min(360, m * 0.31))
        : Math.max(170, Math.min(260, m * 0.5));
    }
    var target = { x: W / 2, y: H / 2 };
    var pos = { x: W / 2, y: H / 2, vx: 0, vy: 0 };
    var alpha = finePointer ? 0 : 1;
    var alphaTarget = finePointer ? 0 : 1;

    if (finePointer) {
      window.addEventListener("pointermove", function (e) {
        if (e.pointerType && e.pointerType !== "mouse") return;
        target.x = e.clientX;
        target.y = e.clientY;
        alphaTarget = 1;
      }, { passive: true });
      document.addEventListener("pointerleave", function () { alphaTarget = 0; });
      window.addEventListener("blur", function () { alphaTarget = 0; });
    }

    function accentRGB() {
      var probe = document.createElement("canvas");
      probe.width = probe.height = 1;
      var pc = probe.getContext("2d");
      var v = "";
      try {
        v = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
      } catch (e) { /* default below */ }
      if (!pc || !v) return [0.86, 0.15, 0.39];
      pc.fillStyle = "#db2763";
      pc.fillStyle = v;
      pc.fillRect(0, 0, 1, 1);
      var d = pc.getImageData(0, 0, 1, 1).data;
      return [d[0] / 255, d[1] / 255, d[2] / 255];
    }
    var accent = accentRGB();
    document.addEventListener("ppg:accent-change", function () { accent = accentRGB(); });

    var t0 = performance.now();
    var hasVideo = 0;

    function frame(now) {
      requestAnimationFrame(frame);
      if (!logoReady) return;

      // spring, same feel as the CSS drop
      if (!finePointer) {
        var at = (now - t0) / 1000;
        target.x = W / 2 + Math.sin(at * 0.29) * 13;
        target.y = H / 2 + Math.sin(at * 0.21 + 1.3) * 9.75;
      }
      pos.vx = (pos.vx + (target.x - pos.x) * 0.17) * 0.74;
      pos.vy = (pos.vy + (target.y - pos.y) * 0.17) * 0.74;
      pos.x += pos.vx;
      pos.y += pos.vy;
      alpha += (alphaTarget - alpha) * 0.16;

      // No point uploading video frames while the hero is scrolled away.
      var heroVisible = hero.getBoundingClientRect().bottom > 0;
      if (heroVisible && video && video.readyState >= 2 && video.videoWidth) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, videoTex);
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
          gl.uniform2f(U.uVideoRes, video.videoWidth, video.videoHeight);
          hasVideo = 1;
        } catch (e) {
          hasVideo = 0; // cross-origin or not decodable — the wash carries it
        }
      }

      // Viewport coordinates now: the hero scrolls, the canvas does not.
      var lr = logoImg.getBoundingClientRect();
      var hr = hero.getBoundingClientRect();
      gl.uniform2f(U.uRes, W * DPR, H * DPR);
      gl.uniform4f(U.uHeroRect, hr.left * DPR, hr.top * DPR, hr.width * DPR, hr.height * DPR);
      gl.uniform4f(U.uLogoRect, lr.left * DPR, lr.top * DPR, lr.width * DPR, lr.height * DPR);
      gl.uniform2f(U.uPageSize, W * DPR, pageH * DPR);
      gl.uniform1f(U.uScroll, (window.scrollY || window.pageYOffset || 0) * DPR);
      gl.uniform1f(U.uHasPage, pageReady ? 1 : 0);
      gl.uniform2f(U.uBubble, pos.x * DPR, pos.y * DPR);
      gl.uniform1f(U.uRadius, (bubbleSize() / 2) * DPR);
      gl.uniform1f(U.uAlpha, alpha);
      gl.uniform1f(U.uTime, (now - t0) / 1000);
      gl.uniform3f(U.uAccent, accent[0], accent[1], accent[2]);
      gl.uniform1f(U.uHasVideo, hasVideo);

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (film) {
        var side = Math.ceil(bubbleSize() * 1.2); // room for the wobble
        var px = Math.round(side * DPR);
        if (px !== filmPx) {
          filmPx = px;
          film.width = film.height = px;
          film.style.width = film.style.height = side + "px";
          fgl.viewport(0, 0, px, px);
        }
        film.style.transform =
          "translate3d(" + (pos.x - side / 2) + "px," + (pos.y - side / 2) + "px,0)";
        fgl.uniform2f(FU.uRes, px, px);
        fgl.uniform1f(FU.uRadius, (bubbleSize() / 2) * DPR);
        fgl.uniform1f(FU.uAlpha, alpha);
        fgl.uniform1f(FU.uTime, (now - t0) / 1000);
        fgl.clearColor(0, 0, 0, 0);
        fgl.clear(fgl.COLOR_BUFFER_BIT);
        fgl.drawArrays(fgl.TRIANGLES, 0, 3);
      }
      if (!painted) {
        painted = true;
        hero.classList.add("is-gl");
        document.documentElement.classList.add("has-hero-gl");
      }
    }
    requestAnimationFrame(frame);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
