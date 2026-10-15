export function createFolderProperties() {
  const field = document.createElement('label');
  field.className = 'folder-description-field';
  field.htmlFor = 'folder-description';
  const caption = document.createElement('span');
  caption.textContent = '文件夹说明';
  const optional = document.createElement('span');
  optional.className = 'folder-description-optional';
  optional.textContent = '选填';
  caption.append(optional);
  const input = document.createElement('textarea');
  input.id = 'folder-description';
  input.name = 'description';
  input.rows = 4;
  input.maxLength = 1000;
  input.placeholder = '介绍这个文件夹的主题或整理思路';
  field.append(caption, input);
  document.getElementById('folder-message').before(field);
  let baseline = '';
  return {
    prepare(folder = null) { input.value = folder?.description ?? ''; baseline = input.value; },
    value() { return input.value; },
    hasChanges() { return input.value !== baseline; },
    setBusy(value) { input.disabled = value; }
  };
}
