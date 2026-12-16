/** Home hides the editor without changing its current project or preview. */
export class HomeLauncher {
  constructor({ home, editor, toolbar, homeButton, editorButton, recentList,
    hasProject, readRecents, renderRecents, openRecent, focusEditor, focusHome, notify, onChanged=()=>{} }) {
    Object.assign(this, { home, editor, toolbar, homeButton, editorButton, recentList,
      hasProject, readRecents, renderRecents, openRecent, focusEditor, focusHome, notify, onChanged });
    this.generation = 0;
    this.newTab = false;
    this.onHome = true;
    homeButton.onclick = () => {
      const opening = this.show();
      this.focusHome?.();
      return opening;
    };
    editorButton.onclick = () => {
      if (this.showEditor()) this.focusEditor();
    };
  }

  update() {
    const hasProject = this.hasProject();
    this.home.classList.toggle('hidden', !this.onHome);
    this.editor.classList.toggle('home-parked', this.onHome);
    this.editor.inert = this.onHome;
    this.toolbar.classList.toggle('hidden', this.onHome);
    this.homeButton.setAttribute('aria-pressed', String(this.onHome && !this.newTab));
    this.editorButton.setAttribute('aria-pressed', String(!this.onHome));
    this.editorButton.disabled = !hasProject;
    this.editorButton.classList.toggle('hidden', !this.onHome || !hasProject || this.newTab);
    this.onChanged();
  }

  openTab() {
    const opening = this.show({newTab: true});
    this.focusHome?.();
    return opening;
  }

  closeTab() {
    if (!this.newTab) return false;
    if (this.hasProject()) this.editorButton.onclick();
    else this.homeButton.onclick();
    return true;
  }

  async show({newTab = false} = {}) {
    this.newTab = newTab;
    this.onHome = true;
    const generation = ++this.generation;
    this.update();
    this.recentList.textContent = 'Loading recent projects…';
    try {
      const recents = await this.readRecents();
      if (generation !== this.generation || !this.onHome) return;
      this.renderRecents(this.recentList, recents, this.openRecent);
    } catch (error) {
      if (generation !== this.generation || !this.onHome) return;
      this.recentList.textContent = 'Recent projects are unavailable.';
      this.notify(String(error?.message || error));
    }
  }

  showEditor() {
    if (!this.hasProject()) return false;
    this.onHome = false;
    this.newTab = false;
    ++this.generation;
    this.update();
    return true;
  }
}
