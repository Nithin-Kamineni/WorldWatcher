import Autocomplete from '@mui/material/Autocomplete';
import Chip from '@mui/material/Chip';
import TextField from '@mui/material/TextField';

interface TagListFieldProps {
  value: string[];
  onChange: (next: string[]) => void;
  label?: string;
  placeholder?: string;
}

/** A free-text chip list (type, Enter, repeat) - the one copy shared by every Note editor (the
 * text one's "More options" and the canvas ones' options popover), ArticleForm's tags and
 * FactionFormDialog's goals/beliefs/resources/locations/members. Sibling of ItemListField: use
 * this for short labels that read as chips, ItemListField for itemized sentences. */
export function TagListField({ value, onChange, label = 'Tags', placeholder = 'Type and press Enter' }: TagListFieldProps) {
  return (
    <Autocomplete<string, true, false, true>
      multiple
      freeSolo
      options={[]}
      value={value}
      onChange={(_e, next) => onChange(next as string[])}
      renderValue={(vals, getItemProps) => vals.map((tag, index) => <Chip label={tag} size="small" {...getItemProps({ index })} key={tag} />)}
      renderInput={(params) => <TextField {...params} label={label} placeholder={placeholder} />}
    />
  );
}
