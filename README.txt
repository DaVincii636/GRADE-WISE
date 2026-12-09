Grade scale button + larger percentage equivalents
Copy the GradeWise folder over the project's GradeWise folder (same paths).

NEW      GradeWise/Views/Shared/_GradeScaleModal.cshtml   (Grade scale window, shared)
CHANGED  GradeWise/Views/Faculty/Course.cshtml
CHANGED  GradeWise/Views/Student/_GradeTables.cshtml
CHANGED  GradeWise/Content/Site.css                        (rules appended at the end)

If the new .cshtml is not picked up, add it to GradeWise.csproj as <Content Include="Views\Shared\_GradeScaleModal.cshtml" />.
