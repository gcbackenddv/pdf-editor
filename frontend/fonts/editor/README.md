# Add Text fonts

The browser loads these files directly. The PDF backend creates static instances
of the same fonts at the requested weight. Keep the files and accompanying
SIL Open Font Licenses together when deploying the editor.

| Family | Google Fonts source | Weight range |
| --- | --- | --- |
| Sans | [Roboto Flex](https://github.com/google/fonts/tree/main/ofl/robotoflex) | 100–1000 |
| Serif | [Roboto Serif](https://github.com/google/fonts/tree/main/ofl/robotoserif) | 100–900 |
| Mono | [Source Code Pro](https://github.com/google/fonts/tree/main/ofl/sourcecodepro) | 200–900 |
| Bengali for Sans and Mono | [Noto Sans Bengali](https://github.com/google/fonts/tree/main/ofl/notosansbengali) | 100–900 |
| Bengali for Serif | [Noto Serif Bengali](https://github.com/google/fonts/tree/main/ofl/notoserifbengali) | 100–900 |

Source Code Pro is unchanged. For the other families, fontTools pinned all
axes except `wght` to their defaults. Roboto Flex Italic uses `slnt=-10`.
Both Noto Bengali families share the same license and use synthetic italics.
