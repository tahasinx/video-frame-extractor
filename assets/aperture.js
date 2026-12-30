/* A six-blade iris in SVG: the home screen, the shutter and the opening transition. */
(function () {
    'use strict';
    const NS = 'http://www.w3.org/2000/svg';
    const BLADES = 6;
    const REACH = 5; // blades run past the viewBox, which clips them

    window.createAperture = function (svg, colors, open) {
        const calm = matchMedia('(prefers-reduced-motion: reduce)');
        const blades = Array.from({ length: BLADES }, (_, i) => {
            const blade = document.createElementNS(NS, 'polygon');
            blade.setAttribute('fill', colors[i % colors.length]);
            // A hairline in the blade's own colour hides seams between blades.
            blade.setAttribute('stroke', colors[i % colors.length]);
            blade.setAttribute('stroke-width', '0.006');
            svg.append(blade);
            return blade;
        });
        let current;
        let frame = 0;

        /** r is the radius of the hole: 0 is shut, 1.8 clears the whole viewBox. */
        function draw(r) {
            current = r;
            const turn = (1.8 - r) * 0.9; // the hole twists as it closes
            const corner = (k) => {
                const a = turn + k * 2 * Math.PI / BLADES;
                return [Math.max(r, 0.0001) * Math.cos(a), Math.max(r, 0.0001) * Math.sin(a)];
            };
            const along = (k) => { // far point on the edge from corner k through k + 1
                const [x1, y1] = corner(k);
                const [x2, y2] = corner(k + 1);
                const d = REACH / Math.hypot(x2 - x1, y2 - y1);
                return [x2 + (x2 - x1) * d, y2 + (y2 - y1) * d];
            };
            blades.forEach((blade, k) => {
                blade.setAttribute('points', [corner(k), corner(k + 1), along(k), along(k - 1)].map((p) => p.map((n) => n.toFixed(4))).join(' '));
            });
        }

        function to(target, ms) {
            cancelAnimationFrame(frame);
            if (calm.matches || !ms) { draw(target); return Promise.resolve(); }
            const from = current;
            const began = performance.now();
            return new Promise((resolve) => {
                (function tick(now) {
                    const t = Math.min(1, Math.max(0, now - began) / ms);
                    draw(from + (target - from) * (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2));
                    if (t < 1) frame = requestAnimationFrame(tick);
                    else resolve();
                })(began);
            });
        }

        draw(open);
        return { to };
    };
})();
