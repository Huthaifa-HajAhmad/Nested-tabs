# Privacy

Nested Tabs collects no data. It has no account, no server, no analytics and no advertising.

## Website icons

The popup shows the small icon of each site. It loads the icon from the address the site gave the browser, so opening the popup can send a request for that icon to the site. The request does not say which page you came from (no `Referer` header). The extension makes no other network requests.

## What it reads

The browser gives the extension the title, address, icon and state of your open tabs, and the name and colour of your tab groups. The browser shows this as "Read your browsing history". Nested Tabs cannot read or change the content of web pages, and it does not run in InPrivate or Incognito windows.

## What it stores on your computer

| Data | Where | How long |
| :--- | :--- | :--- |
| Settings, grouping rules and grouping counts per site | Extension storage | Until you change them or remove the extension |
| The tree with titles and addresses of open tabs, snapshots and Undo steps | The extension's own database | Older Undo steps and automatic snapshots are replaced by newer ones |
| Folders of windows you closed | The extension's own database | 7 days, at most 10 windows |
| Session diagnostics: command names, times and error codes, without titles or addresses | Memory only | Until the browser closes |

Removing the extension deletes all of it. Export the snapshots you want to keep first.

## Exported files

An exported file contains tab titles and addresses. Addresses can include private information after a `?`. Turn on the option that removes these parts before you share a file. User names and passwords inside addresses are always removed.
