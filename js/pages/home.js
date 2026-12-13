/**
 * home.js — Homepage
 *
 * Main entry point for the homepage. Handles data loading, initialization
 * of components (countdown, carousel, animations), and rendering of dynamic content.
 */

/* Imports */

import { animateOnScroll, setupSmoothScrolling } from '../core/animations.js';
import { initCountdown, setCountdownData } from '../components/countdown.js';
import { renderForm } from '../components/form-strip.js';
import { fetchCurrentSeasonMatches, fetchTeamSeasonStats, fetchAllMatches, fetchSeasonPlayers } from '../services/data-service.js';

/* Animation Elements Registry */

// Static content: revealed immediately, no data needed.
const staticAnimationElements = [
    { selector: '.hero',                containerSelector: null },
    { selector: '.carousel-container',  containerSelector: null },
    { selector: '.contact-card',        containerSelector: 'section' },
    { selector: '.cta-section',         containerSelector: null },
    { selector: '.map-container',       containerSelector: null },
    { selector: '.section-title',       containerSelector: 'section' },
    { selector: '.section-subtitle',    containerSelector: 'section' },
    { selector: '.form-description',    containerSelector: null }
];

// Data-driven content: revealed once its own data has arrived, so visitors
// never see placeholder zeros or "laden..." text fade in.
const matchAnimationElements = [
    { selector: '.countdown-block',     containerSelector: null },
    { selector: '#home-match-sponsor',  containerSelector: null },
    { selector: '.upcoming-match-name', containerSelector: null },
    { selector: '.form-result',         containerSelector: null }
];

const statAnimationElements = [
    { selector: '.stat-card',           containerSelector: 'section' }
];

/* Page Initialization */

// The match and stat modals load their own partials (see modals/*.js),
// so nothing here waits on them either.
document.addEventListener('DOMContentLoaded', () => {
    // Everything below needs no data, so it starts right away.
    initCarousel();
    setupSmoothScrolling();

    const hero = document.querySelector('.hero');
    if (hero) hero.classList.add('animate-in');

    animateOnScroll(staticAnimationElements);

    // Data loads in the background and fills in the placeholders.
    loadMatches();
    loadTeamStats();
});

/* Data Loading */

let currentSeasonData = null;
let playersPromise    = null;

// Players are only needed when the "Doelpunten" card is opened.
// The underlying CSV is the current-season sheet that is already cached,
// so this resolves without a new network request.
function getSeasonPlayers() {
    if (!playersPromise) {
        playersPromise = fetchSeasonPlayers().catch(error => {
            playersPromise = null;
            throw error;
        });
    }
    return playersPromise;
}

async function loadMatches() {
    try {
        const currentSeason = await fetchCurrentSeasonMatches();
        currentSeasonData = currentSeason;

        setCountdownData(currentSeason.upcoming);
        initCountdown();
        setupStatCardInteractions();

        await renderRecentForm(currentSeason.past);
    } catch (error) {
        console.error('Error fetching matches:', error);
        renderErrorState();
    } finally {
        animateOnScroll(matchAnimationElements);
    }
}

/**
 * Renders the last 5 played matches. The current season normally has enough
 * results; only at the start of a season (fewer than 5) the full match
 * history is fetched to fill the strip.
 */
async function renderRecentForm(pastMatches) {
    const FORM_LENGTH = 5;
    const played      = pastMatches.filter(m => m.result && m.score);

    // `past` is sorted oldest -> newest, which is the display order.
    renderForm(played.slice(-FORM_LENGTH));
    animateOnScroll(matchAnimationElements);

    if (played.length >= FORM_LENGTH) return;

    try {
        const allMatches = await fetchAllMatches();               // newest first
        const last5      = allMatches.filter(m => m.result && m.score).slice(0, FORM_LENGTH).reverse();

        if (last5.length > played.length) {
            renderForm(last5);
            animateOnScroll(matchAnimationElements);
        }
    } catch (error) {
        console.error('Error fetching match history for form:', error);
        if (played.length === 0) {
            document.getElementById('form-results').innerHTML = '<p>Geen vorm beschikbaar.</p>';
        }
    }
}

async function loadTeamStats() {
    try {
        const stats = await fetchTeamSeasonStats();
        renderTeamStats(stats);
    } catch (error) {
        console.error('Error loading team season stats:', error);
        renderTeamStats({});
    } finally {
        animateOnScroll(statAnimationElements);
    }
}

function setupStatCardInteractions() {
    if (!currentSeasonData) return;

    const pastMatches = currentSeasonData.past;
    const cards = document.querySelectorAll('.stat-card');

    // Helper to get opponent name
    const getOpponent = (match) => match.isHome ? match.title.split(' vs ')[1] : match.title.split(' vs ')[0];

    // 1. Wedstrijden
    cards[0]?.addEventListener('click', () => {
        const counts = {};
        pastMatches.forEach(m => {
            const opp = getOpponent(m);
            counts[opp] = (counts[opp] || 0) + 1;
        });

        const data = Object.entries(counts)
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([opp, count]) => ({ title: opp, badge: `${count}x` }));

        window.statModal?.show({
            title: 'Tegenstanders',
            headerIconHtml: '<i class="icon-handshake-solid"></i>',
            theme: 'var(--dark-blue)',
            data
        }, cards[0]);
    });

    // 2. Overwinningen
    cards[1]?.addEventListener('click', () => {
            const wins = pastMatches.filter(m => m.result === 'winst').sort((a, b) => {
                // Helper functie om de winstmarge correct te berekenen (rekening houdend met uit/thuis)
                const getMargin = (match) => {
                    const s = match.score.split('-');
                    const teamScore = match.isHome ? parseInt(s[0]) : parseInt(s[1]);
                    const oppScore = match.isHome ? parseInt(s[1]) : parseInt(s[0]);
                    return teamScore - oppScore;
                };
                return getMargin(b) - getMargin(a);
            });
    
            const data = wins.map(m => ({
                title: getOpponent(m), subtitle: m.dateTime.displayDate, badge: m.score
            }));
    
            window.statModal?.show({
                title: 'Overwinningen',
                headerIconHtml: '<div class="result-icon win"><i class="icon-check-solid"></i></div>',
                theme: 'var(--light-green)',
                data
            }, cards[1]);
        });

    // 3. Doelpunten
    cards[2]?.addEventListener('click', async () => {
        let players = [];
        try {
            players = await getSeasonPlayers();
        } catch (error) {
            console.error('Error loading season players:', error);
        }

        const scorers = players.filter(p => p.goals > 0).sort((a, b) => b.goals - a.goals);

        const formatName = (name) => {
            return name.toLowerCase().replace(/\b\w/g, char => char.toUpperCase());
        };

        const data = scorers.map(p => ({
            title: formatName(p.name),
            badge: p.goals
        }));

        window.statModal?.show({
            title: 'Doelpunten',
            headerIconHtml: '<i class="icon-futbol-solid"></i>',
            theme: 'var(--dynamo-red)',
            data
        }, cards[2]);
    });

// 4. Clean Sheets
    cards[3]?.addEventListener('click', () => {
        const cleanSheets = pastMatches.filter(m => {
            const scores = m.score.split('-');
            // Bij thuiswedstrijd is tegenstander [1], bij uitwedstrijd is tegenstander [0]
            const opponentScore = m.isHome ? parseInt(scores[1]) : parseInt(scores[0]);
            return opponentScore === 0;
        }).sort((a, b) => {
            // Doelsaldo correct berekenen voor de sortering
            const getMargin = (match) => {
                const s = match.score.split('-');
                const teamScore = match.isHome ? parseInt(s[0]) : parseInt(s[1]);
                const oppScore = match.isHome ? parseInt(s[1]) : parseInt(s[0]);
                return teamScore - oppScore;
            };
            return getMargin(b) - getMargin(a);
        });

        const data = cleanSheets.map(m => ({
            title: getOpponent(m), subtitle: m.dateTime.displayDate, badge: m.score
        }));

        window.statModal?.show({
            title: 'Clean sheets',
            headerIconHtml: '<i class="icon-shield-halved-solid"></i>',
            theme: 'var(--golden-yellow)',
            data
        }, cards[3]);
    });
}

/* Rendering */

function renderTeamStats(stats) {
    document.getElementById('team-matches-played').textContent = stats.matchesPlayed || 0;
    document.getElementById('team-wins').textContent           = stats.wins           || 0;
    document.getElementById('team-goals-scored').textContent   = stats.goalsScored    || 0;
    document.getElementById('team-clean-sheets').textContent   = stats.cleanSheets    || 0;
}

// Match-related placeholders only. Team stats have their own fallback in
// loadTeamStats(), so a failing match sheet no longer resets loaded stats to 0.
function renderErrorState() {
    document.getElementById('next-match-title').textContent = 'Geen wedstrijden gepland in de nabije toekomst.';
    document.getElementById('countdown').style.display      = 'none';
    document.getElementById('form-results').innerHTML       = '<p>Geen vorm beschikbaar.</p>';

    // The sponsor block is static markup that setCountdownData() normally fills or hides;
    // without match data it must not show a lone "Matchbalsponsor" label.
    const sponsorBlock = document.getElementById('home-match-sponsor');
    if (sponsorBlock) sponsorBlock.style.display = 'none';
}

/* Carousel */

function initCarousel() {
    const carousel  = document.getElementById('carousel');
    const container = document.querySelector('.carousel-container');
    const slides    = document.querySelectorAll('.slide');
    const prevBtn   = document.getElementById('prevBtn');
    const nextBtn   = document.getElementById('nextBtn');
    const dotsCont  = document.getElementById('dotsContainer');

    if (!carousel || slides.length === 0) return;

    let currentIndex    = 0;
    const totalSlides   = slides.length;
    let isTransitioning = false;
    let autoPlayInterval;

    // Clone first and last slide for seamless infinite loop
    const firstClone = slides[0].cloneNode(true);
    const lastClone  = slides[totalSlides - 1].cloneNode(true);
    firstClone.classList.add('clone');
    lastClone.classList.add('clone');

    carousel.appendChild(firstClone);
    carousel.insertBefore(lastClone, carousel.firstChild);

    carousel.style.transition = 'none';
    carousel.style.transform  = 'translateX(-100%)';
    carousel.offsetHeight;

    // Create pagination dots
    slides.forEach((_, i) => {
        const dot = document.createElement('div');
        dot.classList.add('dot');
        if (i === 0) dot.classList.add('active');
        dot.addEventListener('click', () => goToSlide(i));
        dotsCont.appendChild(dot);
    });

    const dots = document.querySelectorAll('.dot');

    function setTransition(active) {
        carousel.style.transition = active
            ? 'transform 0.6s cubic-bezier(0.4, 0, 0.2, 1)'
            : 'none';
    }

    function updatePosition() {
        carousel.style.transform = `translateX(-${(currentIndex + 1) * 100}%)`;
    }

    function updateDots() {
        dots.forEach((d, i) => d.classList.toggle('active', i === currentIndex));
    }

    function goToSlide(index) {
        if (isTransitioning) return;
        isTransitioning = true;
        currentIndex = index;
        setTransition(true);
        updatePosition();
        updateDots();
    }

    function nextSlide() { goToSlide(currentIndex + 1); }
    function prevSlide() { goToSlide(currentIndex - 1); }

    // Handle infinite loop after transition
    carousel.addEventListener('transitionend', () => {
        setTransition(false);

        if (currentIndex >= totalSlides) {
            currentIndex = 0;
            requestAnimationFrame(updatePosition);
        } else if (currentIndex < 0) {
            currentIndex = totalSlides - 1;
            requestAnimationFrame(updatePosition);
        }

        isTransitioning = false;
    });

    // Auto-play controls (always clear first so intervals can never stack)
    function startAutoPlay() {
        clearInterval(autoPlayInterval);
        autoPlayInterval = setInterval(() => goToSlide(currentIndex + 1), 4000);
    }
    function resetAutoPlay() { startAutoPlay(); }

    nextBtn.addEventListener('click', () => { nextSlide(); resetAutoPlay(); });
    prevBtn.addEventListener('click', () => { prevSlide(); resetAutoPlay(); });

    // Touch / Swipe support
    const SWIPE_DISTANCE   = 50;   // px: a slow swipe must travel this far
    const FLICK_DISTANCE   = 20;   // px: a quick flick may be shorter...
    const FLICK_MAX_TIME   = 250;  // ms: ...if it is this fast
    const INTENT_THRESHOLD = 8;    // px: movement needed to decide horizontal vs vertical

    let touchStartX = 0, touchStartY = 0, touchStartTime = 0;
    let isDragging = false;
    let isHorizontal = null;       // null until the gesture direction is known

    function touchStart(e) {
        if (e.touches.length !== 1) return;

        touchStartX    = e.touches[0].clientX;
        touchStartY    = e.touches[0].clientY;
        touchStartTime = Date.now();
        isDragging     = true;
        isHorizontal   = null;

        clearInterval(autoPlayInterval);
    }

    function touchMove(e) {
        if (!isDragging) return;

        const dx = e.touches[0].clientX - touchStartX;
        const dy = e.touches[0].clientY - touchStartY;

        if (isHorizontal === null && (Math.abs(dx) > INTENT_THRESHOLD || Math.abs(dy) > INTENT_THRESHOLD)) {
            isHorizontal = Math.abs(dx) > Math.abs(dy);
        }

        // Keep the page from scrolling sideways while the user swipes the carousel.
        if (isHorizontal && e.cancelable) e.preventDefault();
    }

    function touchEnd(e) {
        if (!isDragging) return;
        isDragging = false;

        const touch = e.changedTouches && e.changedTouches[0];
        if (e.type === 'touchend' && touch && isHorizontal) {
            const dx      = touch.clientX - touchStartX;
            const elapsed = Date.now() - touchStartTime;
            const isSwipe = Math.abs(dx) > SWIPE_DISTANCE
                || (Math.abs(dx) > FLICK_DISTANCE && elapsed < FLICK_MAX_TIME);

            if (isSwipe) {
                if (dx < 0) nextSlide();
                else        prevSlide();
            }
        }

        startAutoPlay();
    }

    // Event listeners for touch
    container.addEventListener('touchstart',  touchStart,  { passive: true });
    container.addEventListener('touchmove',   touchMove,   { passive: false });
    container.addEventListener('touchend',    touchEnd,    { passive: true });
    container.addEventListener('touchcancel', touchEnd,    { passive: true });

    // Keyboard navigation (left/right arrows while the carousel is on screen)
    document.addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (document.body.classList.contains('modal-open')) return;

        const target = e.target;
        if (target instanceof HTMLElement
            && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;

        const rect = container.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;

        if (e.key === 'ArrowRight') nextSlide();
        else                        prevSlide();
        resetAutoPlay();
    });

    // Pause autoplay on hover
    container.addEventListener('mouseenter', () => clearInterval(autoPlayInterval));
    container.addEventListener('mouseleave', startAutoPlay);

    // Initialize carousel
    updateDots();
    startAutoPlay();
}
