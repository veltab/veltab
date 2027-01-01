---
"@veltab/console": patch
---

Fix the create-browser dialog not scrolling. The batch-create change had put the dialog's flex/overflow classes on the form's fieldset, whose content box does not establish a scroll container, so with Advanced settings expanded the lower fields (Start URL, Hosting location) overflowed past the footer and could not be reached. The scroll classes are back on a plain div and the fieldset now sits inside it, keeping the disable-while-creating behavior.
