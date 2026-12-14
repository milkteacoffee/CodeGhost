use std::{collections::HashSet, path::{Path, PathBuf}, sync::Mutex};
use crate::{workspace::WorkspaceState, workspace_lock};

pub struct Leases {
    directory: PathBuf,
    owned: Mutex<HashSet<String>>,
}
impl Leases {
    pub fn new(app_data: &Path) -> Self {
        Self { directory: app_data.join("workspace-locks"), owned: Mutex::new(HashSet::new()) }
    }
    pub fn acquire(&self, workspace: &WorkspaceState, path: &str, read_only: bool, parent: Option<&str>, session: Option<&str>) -> Result<String, String> {
        let path = workspace.root_for(Some(path))?;
        let mut owned = self.owned.lock().map_err(|_| "工作区租约状态不可用")?;
        if parent.is_some_and(|id| !owned.contains(id)) { return Err("父租约不属于当前运行".into()); }
        let id = workspace_lock::acquire_session(&self.directory, &path.to_string_lossy(), read_only, parent, session)?;
        owned.insert(id.clone());
        Ok(id)
    }
    pub fn release(&self, id: &str) -> Result<(), String> {
        let mut owned = self.owned.lock().map_err(|_| "工作区租约状态不可用")?;
        if !owned.contains(id) { return Err("不能释放其他运行的工作区租约".into()); }
        workspace_lock::release_in(&self.directory, id)?;
        owned.remove(id);
        Ok(())
    }
    pub fn cleanup(&self) -> Result<(), String> {
        let mut owned = self.owned.lock().map_err(|_| "工作区租约状态不可用")?;
        for id in owned.clone() {
            workspace_lock::release_in(&self.directory, &id)?;
            owned.remove(&id);
        }
        Ok(())
    }
}
impl Drop for Leases {
    fn drop(&mut self) { let _ = self.cleanup(); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ownership_conflicts_and_drop_use_shared_registry() {
        let directory=tempfile::tempdir().unwrap();
        let root=directory.path().canonicalize().unwrap();
        let workspace=WorkspaceState::new(root.clone());
        let first=Leases::new(&root);let second=Leases::new(&root);
        let key = "a".repeat(64);
        let id=first.acquire(&workspace,&root.to_string_lossy(),false,None,Some(&key)).unwrap();
        assert!(second.acquire(&workspace,&root.to_string_lossy(),true,None,None).is_err());
        assert!(workspace_lock::acquire_session(&root.join("workspace-locks"), "D:/other-tree", false, None, Some(&key)).is_err());
        assert!(second.release(&id).is_err());
        assert!(second.acquire(&workspace,&root.to_string_lossy(),true,Some(&id),None).is_err());
        let child=first.acquire(&workspace,&root.to_string_lossy(),true,Some(&id),None).unwrap();
        first.release(&child).unwrap();
        drop(first);
        let next=second.acquire(&workspace,&root.to_string_lossy(),false,None,Some(&key)).unwrap();
        second.release(&next).unwrap();
    }
}
