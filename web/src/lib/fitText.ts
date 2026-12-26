const MIN_PX = 14

/**
 * Sets `--fit` on the current box: the largest type, no larger than its usual
 * size, at which the whole line fits under the box's height limit.
 */
export function fitText(box: HTMLElement) {
  const list = box.parentElement
  if (!list) return

  // Measured on a hidden copy: the box itself may be part-way through growing.
  const probe = box.cloneNode(true) as HTMLElement
  const text = probe.querySelector<HTMLElement>('.bubble-text')
  if (!text) return
  probe.classList.add('is-current', 'bubble-probe')
  probe.style.removeProperty('--fit')
  const { paddingLeft, paddingRight } = getComputedStyle(list)
  const width = list.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
  probe.style.width = `${width}px`
  list.append(probe)

  const limit = parseFloat(getComputedStyle(probe).maxHeight)
  probe.style.maxHeight = 'none'
  const fits = (px: number) => {
    text.style.fontSize = `${px}px`
    return probe.offsetHeight <= limit
  }
  let size = parseFloat(getComputedStyle(text).fontSize)
  if (!fits(size)) {
    let low = MIN_PX
    let high = size
    while (high - low > 0.5) {
      const middle = (low + high) / 2
      if (fits(middle)) low = middle
      else high = middle
    }
    size = low
  }

  probe.remove()
  box.style.setProperty('--fit', `${size}px`)
}
