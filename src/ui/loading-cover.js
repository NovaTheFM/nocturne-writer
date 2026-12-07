export function createLoadingCover(className, { particles = false } = {}) {
  const template = document.getElementById('loading-cover-template');
  const cover = template.content.firstElementChild.cloneNode(true);
  cover.className = className;
  if (particles) {
    const container = cover.querySelector('.preloader-particles');
    for (let index = 0; index < 50; index += 1) {
      const particle = document.createElement('div');
      const size = `${1 + Math.random() * 3}px`;
      particle.className = 'particle';
      particle.style.left = `${Math.random() * 100}vw`;
      particle.style.width = particle.style.height = size;
      particle.style.animationDelay = `${Math.random() * 2}s`;
      particle.style.animationDuration = `${Math.random() * 3 + 2}s`;
      container.append(particle);
    }
  }
  return cover;
}
